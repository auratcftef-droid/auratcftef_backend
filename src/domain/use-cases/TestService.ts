import { prisma } from '@infrastructure/prisma/connection';
import {
  NotFoundError,
  ValidationError,
  ConflictError,
  AuthorizationError
} from '@interfaces/http/middleware/errorHandler';
import {
  TestWithDetails,
  CreateTestRequest,
  StartTestResponse,
  SubmitTestRequest,
  TestQuestion,
  PaginationParams,
  FilterParams
} from '@shared/types';
import { UserRole, SubscriptionTier, TestAttemptStatus, TestStatus, CourseLevel } from '@prisma/client';
import { logger } from '@shared/utils/logger';
import { AIService } from './AiService';
import { getRandomTestImage } from '@shared/utils/testImages';
import { CloudinaryService } from './CloudinaryService';

export class TestService {
  /**
   * Create a new test (Manager/Admin only)
   */
  static async createTest(
    testData: CreateTestRequest,
    createdById: string,
    creatorRole: UserRole
  ): Promise<TestWithDetails> {
    try {
      // Check authorization
      if (![UserRole.ADMIN, UserRole.SENIOR_MANAGER, UserRole.JUNIOR_MANAGER].includes(creatorRole as any)) {
        throw new AuthorizationError('Access denied. Manager role required.');
      }

      // Assign image based on category if not provided
      const testImage = testData.image || getRandomTestImage(testData.category);

      // Create test
      const test = await prisma.test.create({
        data: {
          ...testData,
          image: testImage, // Assign category-specific image
          createdById,
          status: TestStatus.DRAFT
        },
        include: {
          createdBy: {
            select: {
              id: true,
              firstName: true,
              lastName: true
            }
          },
          questions: true,
          attempts: true
        }
      });

      logger.info('Test created successfully', {
        testId: test.id,
        title: test.title,
        createdById
      });

      return test;
    } catch (error) {
      logger.error('Failed to create test', { testData, createdById, error });
      throw error;
    }
  }

  /**
   * Create a new test with questions (Manager/Admin only)
   */
  static async createTestWithQuestions(
    testData: CreateTestRequest,
    questionsData: any[],
    createdById: string,
    creatorRole: UserRole
  ): Promise<TestWithDetails> {
    try {
      // Check authorization
      if (![UserRole.ADMIN, UserRole.SENIOR_MANAGER, UserRole.JUNIOR_MANAGER].includes(creatorRole as any)) {
        throw new AuthorizationError('Access denied. Manager role required.');
      }

      // Create test with questions in a transaction
      // Increase transaction timeout to 30 seconds for large test creation
      const result = await prisma.$transaction(async (tx) => {
        // Extract fileUrl from testData if present (for reading comprehension - entire PDF)
        const testDataWithFileUrl = testData as any;
        const fileUrl = testDataWithFileUrl.fileUrl;
        const tags = testData.tags || [];

        // Assign image based on category if not provided
        const testImage = testData.image || getRandomTestImage(testData.category);

        // Handle multi-level and subscription - prepare data (like courses do)
        const levels = testData.levels || [testData.level];
        const subscriptions = testData.subscriptions || [testData.requiredTier];
        const disableVariants = testData.disableVariants === true;

        // Create test with availableLevels and availableSubscriptions (like courses)
        const test = await tx.test.create({
          data: {
            title: testData.title,
            description: testData.description,
            type: testData.type,
            level: testData.level,
            category: testData.category,
            requiredTier: testData.requiredTier,
            // Store multiple levels/subscriptions in JSON fields (like courses)
            availableLevels: levels.length > 1 ? levels : null as any,
            availableSubscriptions: subscriptions.length > 1 ? subscriptions : null as any,
            duration: testData.duration,
            questionCount: testData.questionCount,
            difficulty: testData.difficulty,
            passingScore: testData.passingScore,
            tags: tags,
            image: testImage, // Assign category-specific image
            ...(fileUrl ? { fileUrl } : {}), // PDF URL for entire document (Compréhension Écrite)
            aiPowered: testData.aiPowered || false,
            hasAIFeedback: testData.hasAIFeedback || false,
            isOfficial: testData.isOfficial || false,
            // instructions: testData.instructions,
            createdById,
            status: TestStatus.PUBLISHED, // Publish immediately for questionnaires
            isPublished: true
          }
        });

        // Create questions
        if (questionsData && questionsData.length > 0) {
          logger.info('Creating questions', {
            testId: test.id,
            questionCount: questionsData.length,
            firstQuestion: questionsData[0]
          });

          const questionsToCreate = questionsData.map((question, index) => {
            // Ensure options is JSON (array or null)
            let optionsJson: any = null;
            if (question.options) {
              if (Array.isArray(question.options)) {
                // If options is array, wrap it in object to store metadata
                optionsJson = {
                  choices: question.options,
                  section: question.section || null // Store section metadata
                };
              } else if (typeof question.options === 'object') {
                // If already object, add section metadata
                optionsJson = {
                  ...question.options,
                  section: question.section || question.options.section || null
                };
              } else {
                logger.warn('Invalid options format', { questionIndex: index, options: question.options });
                optionsJson = {
                  choices: [],
                  section: question.section || null
                };
              }
            } else if (question.section) {
              // If no options but has section, create object with section
              optionsJson = {
                choices: [],
                section: question.section
              };
            }

            const writingConstraints = {
              minWords: question.minWords ?? null,
              maxWords: question.maxWords ?? null,
              writingType: question.writingType ?? null
            };

            const hasWritingConstraints = Object.values(writingConstraints).some(value => value !== null && value !== undefined);

            if (hasWritingConstraints) {
              if (!optionsJson || typeof optionsJson !== 'object') {
                optionsJson = {
                  choices: Array.isArray(question.options) ? question.options : [],
                  section: question.section || null
                };
              }

              optionsJson = {
                ...optionsJson,
                writingConstraints,
                section: optionsJson.section ?? question.section ?? null
              };
            }

            // Ensure correctAnswer is JSON (can be number, string, boolean, or object)
            let correctAnswerJson: any;
            if (question.correctAnswer !== undefined && question.correctAnswer !== null) {
              // Already valid JSON type (number, string, boolean, object)
              correctAnswerJson = question.correctAnswer;
            } else {
              // Default based on type
              if (question.type === 'fill-in-the-blank') {
                // Fill-in-the-blank questions don't require correctAnswer - AI will correct them
                correctAnswerJson = "Réponse évaluée par l'IA basée sur le passage";
              } else if (question.type === 'multiple-choice') {
                logger.warn('Missing correctAnswer for MCQ', { questionIndex: index });
                correctAnswerJson = 0;
              } else if (question.type === 'true-false') {
                logger.warn('Missing correctAnswer for true-false', { questionIndex: index });
                correctAnswerJson = true;
              } else {
                logger.warn('Missing correctAnswer', { questionIndex: index });
                correctAnswerJson = '';
              }
            }

            // Validate category and level are valid enum values
            const category = question.category || testData.category;
            const level = question.level || testData.level;

            logger.info('Question data prepared', {
              index,
              questionText: question.questionText?.substring(0, 50),
              type: question.type,
              optionsIsArray: Array.isArray(optionsJson),
              correctAnswerType: typeof correctAnswerJson,
              category,
              level
            });

            return {
              testId: test.id,
              questionText: question.questionText,
              type: question.type,
              options: optionsJson, // JSON field - can be array, object, or null
              correctAnswer: correctAnswerJson, // JSON field - required
              points: question.points || 1,
              explanation: question.explanation || null,
              passage: question.passage || null,
              fileUrl: question.fileUrl || null,
              order: question.order || index + 1,
              level: level, // CourseLevel enum
              category: category // CourseCategory enum
            };
          });

          await tx.testQuestion.createMany({
            data: questionsToCreate
          });

          logger.info('Questions created successfully', {
            testId: test.id,
            questionCount: questionsToCreate.length
          });
        }

        // Only create variants if disableVariants is false AND we want separate tests
        // For questionnaire builder, we always use disableVariants=true, so no variants are created
        // The test already has availableLevels and availableSubscriptions stored (like courses)
        if (!disableVariants && (levels.length > 1 || subscriptions.length > 1)) {
          const variants = [];

          for (const level of levels) {
            for (const subscription of subscriptions) {
              // Skip the primary test (already created)
              if (level === testData.level && subscription === testData.requiredTier) {
                continue;
              }

              variants.push({
                title: testData.title,
                description: testData.description,
                type: testData.type,
                level: level,
                category: testData.category,
                requiredTier: subscription,
                duration: testData.duration,
                questionCount: testData.questionCount,
                difficulty: testData.difficulty,
                passingScore: testData.passingScore,
                tags: testData.tags,
                aiPowered: testData.aiPowered || false,
                hasAIFeedback: testData.hasAIFeedback || false,
                isOfficial: testData.isOfficial || false,
                // instructions: testData.instructions,
                createdById,
                status: TestStatus.PUBLISHED,
                isPublished: true
              });
            }
          }

          // Create variant tests
          if (!testData.disableVariants && variants.length > 0) {
            const createdVariants = await Promise.all(
              variants.map(variant => tx.test.create({ data: variant }))
            );

            // Create questions for each variant
            for (const variant of createdVariants) {
              await tx.testQuestion.createMany({
                data: questionsData.map((question, index) => ({
                  testId: variant.id,
                  questionText: question.questionText,
                  type: question.type,
                  options: question.options,
                  correctAnswer: question.correctAnswer,
                  points: question.points,
                  explanation: question.explanation,
                  passage: question.passage || null,
                  fileUrl: question.fileUrl || null,
                  order: question.order,
                  level: variant.level,
                  category: variant.category
                }))
              });
            }
          }
        }

        // Return test with questions
        return await tx.test.findUnique({
          where: { id: test.id },
          include: {
            createdBy: {
              select: {
                id: true,
                firstName: true,
                lastName: true
              }
            },
            questions: {
              orderBy: { order: 'asc' }
            },
            attempts: true
          }
        });
      }, {
        timeout: 30000, // 30 seconds timeout for large test creation
      });

      if (!result) {
        throw new Error('Failed to create test');
      }

      logger.info('Test with questions created successfully', {
        testId: result.id,
        title: result.title,
        questionCount: questionsData.length,
        createdById
      });

      return result;
    } catch (error: any) {
      // Log detailed error information
      logger.error('Failed to create test with questions', {
        testData: {
          title: testData.title,
          category: testData.category,
          level: testData.level,
          type: testData.type
        },
        questionsDataCount: questionsData?.length,
        firstQuestion: questionsData?.[0],
        createdById,
        error: {
          message: error.message,
          code: error.code,
          meta: error.meta,
          stack: error.stack
        }
      });

      // Provide more specific error messages
      if (error.code === 'P2002') {
        throw new ValidationError('A test with this title already exists');
      } else if (error.code === 'P2003') {
        throw new ValidationError('Invalid reference: The test or related data is invalid');
      } else if (error.message?.includes('Invalid enum value')) {
        throw new ValidationError(`Invalid enum value: ${error.message}. Please check category and level values.`);
      } else if (error.message?.includes('required')) {
        throw new ValidationError(`Missing required field: ${error.message}`);
      }

      throw error;
    }
  }

  /**
   * Get test by ID
   */
  static async getTestById(
    testId: string,
    userId?: string
  ): Promise<TestWithDetails> {
    try {
      const test = await prisma.test.findUnique({
        where: { id: testId },
        include: {
          createdBy: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              role: true
            }
          },
          questions: {
            orderBy: { order: 'asc' }
          },
          attempts: userId ? {
            where: { userId },
            orderBy: { createdAt: 'desc' }
          } : undefined
        }
      });

      if (!test) {
        throw new NotFoundError('Test not found');
      }

      // Check if user has access to this test
      if (test.requiredTier !== SubscriptionTier.FREE && userId) {
        const user = await prisma.user.findUnique({
          where: { id: userId },
          select: { subscriptionTier: true }
        });

        if (user && !this.hasAccessToTier(user.subscriptionTier, test.requiredTier)) {
          throw new AuthorizationError('Subscription upgrade required to access this test');
        }
      }

      // Calculate user-specific data
      let bestScore = 0;
      let attemptsCount = 0;

      if (test.attempts && test.attempts.length > 0) {
        attemptsCount = test.attempts.length;
        const completedAttempts = test.attempts.filter(a => a.status === TestAttemptStatus.COMPLETED && a.score !== null);
        if (completedAttempts.length > 0) {
          bestScore = Math.max(...completedAttempts.map(a => a.score!));
        }
      }

      // Check for duplicate questions before transformation
      const questionIds = test.questions.map((q: any) => q.id);
      const uniqueIds = new Set(questionIds);
      if (questionIds.length !== uniqueIds.size) {
        logger.warn('Duplicate questions detected in test', {
          testId,
          totalQuestions: questionIds.length,
          uniqueQuestions: uniqueIds.size,
          duplicateIds: questionIds.filter((id: string, index: number) => questionIds.indexOf(id) !== index)
        });
        // Remove duplicates - keep first occurrence
        const seenIds = new Set<string>();
        test.questions = test.questions.filter((q: any) => {
          if (seenIds.has(q.id)) {
            return false;
          }
          seenIds.add(q.id);
          return true;
        });
      }

      // Check for duplicate passages
      const passageMap = new Map<string, string[]>();
      test.questions.forEach((q: any) => {
        if (q.passage) {
          const passageKey = q.passage.trim().toLowerCase().substring(0, 200);
          if (!passageMap.has(passageKey)) {
            passageMap.set(passageKey, []);
          }
          passageMap.get(passageKey)!.push(q.id);
        }
      });
      const duplicatePassages = Array.from(passageMap.entries())
        .filter(([_, ids]) => ids.length > 1);
      if (duplicatePassages.length > 0) {
        logger.warn('Duplicate passages detected in test', {
          testId,
          duplicatePassageGroups: duplicatePassages.map(([passage, ids]) => ({
            passagePreview: passage.substring(0, 100),
            questionIds: ids,
            count: ids.length
          }))
        });
      }

      // Transform questions to extract media URLs from options JSON
      // CRITICAL: Do NOT send correctAnswer to frontend during test-taking
      // Correct answers should only be shown on results page after submission
      const transformedQuestions = test.questions.map((q: any) => {
        const question: any = {
          id: q.id,
          text: q.questionText,
          questionText: q.questionText,
          questionTextEn: q.questionTextEn,
          type: q.type,
          // correctAnswer: REMOVED - Only show on results page after submission
          allowPause: true,
          allowRewind: true,
          timeLimit: undefined,
          points: q.points,
          // explanation: REMOVED - Only show on results page after submission
          passage: q.passage || null,
          fileUrl: q.fileUrl || null,
          minWords: q.minWords || null,
          maxWords: q.maxWords || null,
          writingType: q.writingType || null,
          section: (q as any).section || null
        };

        // Extract options - handle both array format and object format
        let options: any = q.options;
        if (typeof options === 'string') {
          try {
            options = JSON.parse(options);
          } catch (e) {
            options = [];
          }
        }

        if (Array.isArray(options)) {
          // Legacy format: options is array of strings
          question.options = options;
        } else if (options && typeof options === 'object') {
          // New format: options is object with choices and media URLs
          if (options.choices && Array.isArray(options.choices)) {
            question.options = options.choices;
          } else if (Array.isArray(options)) {
            question.options = options;
          } else {
            question.options = [];
          }

          // Extract media URLs from options object
          if (options.audioUrl) {
            question.audioUrl = options.audioUrl;
          }
          if (options.videoUrl) {
            question.videoUrl = options.videoUrl;
          }
          if (options.imageUrl) {
            question.imageUrl = options.imageUrl;
          }

          // Extract section metadata from options object
          if (options.section) {
            question.section = options.section;
          }
        } else {
          question.options = [];
        }

        return question;
      });

      // Add computed fields
      const testWithDetails: TestWithDetails & { fileUrl?: string; category?: string } = {
        ...test,
        questions: transformedQuestions as any,
        fileUrl: (test as any).fileUrl || undefined, // Get fileUrl directly from test model
        category: test.category, // Include test category
        isFavorited: false, // Will be calculated separately if needed
        bestScore,
        attemptsCount
      };

      return testWithDetails;
    } catch (error) {
      logger.error('Failed to get test by ID', { testId, userId, error });
      throw error;
    }
  }

  /**
   * Get all tests with pagination and filtering
   */
  static async getAllTests(
    pagination: PaginationParams,
    filters: FilterParams,
    userId?: string
  ): Promise<{
    tests: TestWithDetails[];
    pagination: {
      page: number;
      limit: number;
      total: number;
      totalPages: number;
    };
  }> {
    try {
      const { page = 1, limit = 10, sortBy = 'createdAt', sortOrder = 'desc' } = pagination;
      const { search, level, category, tier, type } = filters;

      // Get user subscription tier if userId is provided
      let userSubscriptionTier: SubscriptionTier | null = null;
      if (userId) {
        const user = await prisma.user.findUnique({
          where: { id: userId },
          select: { subscriptionTier: true }
        });
        userSubscriptionTier = user?.subscriptionTier || null;
      }

      // Build where clause
      const where: any = {
        status: TestStatus.PUBLISHED // Only show published tests to regular users
      };

      // Filter by subscription tier access - only show tests user can access
      if (userSubscriptionTier) {
        // User is authenticated - filter by their subscription tier
        const tierHierarchy = {
          [SubscriptionTier.FREE]: 0,
          [SubscriptionTier.ESSENTIAL]: 1,
          [SubscriptionTier.PREMIUM]: 2,
          [SubscriptionTier.PRO]: 3
        };
        const userTierLevel = tierHierarchy[userSubscriptionTier] || 0;

        // Only show tests where requiredTier level <= user tier level
        const allowedTiers = Object.entries(tierHierarchy)
          .filter(([_, level]) => level <= userTierLevel)
          .map(([tier, _]) => tier as SubscriptionTier);

        where.requiredTier = { in: allowedTiers };
      } else {
        // User is not authenticated - only show FREE tests
        where.requiredTier = SubscriptionTier.FREE;
      }

      if (search) {
        where.OR = [
          { title: { contains: search, mode: 'insensitive' } },
          { titleEn: { contains: search, mode: 'insensitive' } },
          { description: { contains: search, mode: 'insensitive' } },
          { tags: { has: search } }
        ];
      }

      if (level) {
        where.level = level;
      }

      if (category) {
        where.category = category;
      }

      if (tier) {
        // If tier filter is specified, it should still respect user access
        // But allow filtering within accessible tiers
        const requestedTier = tier.toUpperCase() as SubscriptionTier;
        if (userSubscriptionTier) {
          const tierHierarchy = {
            [SubscriptionTier.FREE]: 0,
            [SubscriptionTier.ESSENTIAL]: 1,
            [SubscriptionTier.PREMIUM]: 2,
            [SubscriptionTier.PRO]: 3
          };
          const userTierLevel = tierHierarchy[userSubscriptionTier] || 0;
          const requestedTierLevel = tierHierarchy[requestedTier] || 0;

          // Only apply tier filter if user has access to it
          if (requestedTierLevel <= userTierLevel) {
            where.requiredTier = requestedTier;
          } else {
            // User doesn't have access to requested tier, return empty
            where.requiredTier = { in: [] };
          }
        } else {
          // Not authenticated - only allow FREE tier filter
          if (requestedTier === SubscriptionTier.FREE) {
            where.requiredTier = SubscriptionTier.FREE;
          } else {
            where.requiredTier = { in: [] };
          }
        }
      }

      if (type) {
        where.type = type;
      }

      // Get total count
      const total = await prisma.test.count({ where });

      // Get tests
      const tests = await prisma.test.findMany({
        where,
        include: {
          createdBy: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              role: true
            }
          },
          attempts: userId ? {
            where: { userId },
            orderBy: { createdAt: 'desc' },
            take: 10 // Limit attempts to avoid large payloads
          } : {
            take: 0 // Don't include attempts if no userId
          }
        },
        orderBy: { [sortBy]: sortOrder },
        skip: (page - 1) * limit,
        take: limit
      });

      const totalPages = Math.ceil(total / limit);

      // Deduplicate tests by title (like courses) - group by normalized title
      const testGroups = new Map<string, typeof tests>();

      for (const test of tests) {
        const normalizedTitle = test.title.trim().toLowerCase();
        if (!testGroups.has(normalizedTitle)) {
          testGroups.set(normalizedTitle, []);
        }
        testGroups.get(normalizedTitle)!.push(test);
      }

      // For each group, create a single unified test with aggregated data
      const unifiedTests = Array.from(testGroups.entries()).map(([normalizedTitle, testGroup]) => {
        // Find the primary test (most recent or with most questions)
        const primaryTest = testGroup.reduce((best, current) => {
          if (current.createdAt > best.createdAt) return current;
          if (current.questionCount > best.questionCount) return current;
          return best;
        });

        // Aggregate all levels from all tests in the group
        const allLevelsSet = new Set<CourseLevel>();
        testGroup.forEach(t => {
          // Check if test has availableLevels array (new system)
          if ((t as any).availableLevels && Array.isArray((t as any).availableLevels) && (t as any).availableLevels.length > 0) {
            (t as any).availableLevels.forEach((level: CourseLevel) => allLevelsSet.add(level));
          } else {
            // Old system: use single level field
            allLevelsSet.add(t.level);
          }
        });
        const aggregatedLevels = Array.from(allLevelsSet);

        // Aggregate all subscriptions from all tests in the group
        const allSubscriptionsSet = new Set<SubscriptionTier>();
        testGroup.forEach(t => {
          // Check if test has availableSubscriptions array (new system)
          if ((t as any).availableSubscriptions && Array.isArray((t as any).availableSubscriptions) && (t as any).availableSubscriptions.length > 0) {
            (t as any).availableSubscriptions.forEach((tier: SubscriptionTier) => allSubscriptionsSet.add(tier));
          } else {
            // Old system: use single requiredTier field
            allSubscriptionsSet.add(t.requiredTier);
          }
        });
        const aggregatedSubscriptions = Array.from(allSubscriptionsSet);

        return {
          ...primaryTest,
          // Override with aggregated data
          level: aggregatedLevels[0] || primaryTest.level, // Keep first level as primary for display
          requiredTier: aggregatedSubscriptions[0] || primaryTest.requiredTier, // Keep first tier as primary
          availableLevels: aggregatedLevels, // Store all levels
          availableSubscriptions: aggregatedSubscriptions, // Store all subscriptions
        };
      });

      // Add computed fields
      const testsWithDetails: TestWithDetails[] = unifiedTests.map(test => {
        let bestScore = 0;
        let attemptsCount = 0;

        if (test.attempts && test.attempts.length > 0) {
          attemptsCount = test.attempts.length;
          const completedAttempts = test.attempts.filter(a => a.status === TestAttemptStatus.COMPLETED && a.score !== null);
          if (completedAttempts.length > 0) {
            bestScore = Math.max(...completedAttempts.map(a => a.score!));
          }
        }

        // Extract fileUrl from test tags (same logic as getTestById)
        let fileUrl: string | undefined = undefined;
        const fileUrlTag = test.tags.find(tag => tag.startsWith('fileUrl:'));
        if (fileUrlTag) {
          fileUrl = fileUrlTag.replace('fileUrl:', '');
        }

        return {
          ...test,
          fileUrl: fileUrl, // Include fileUrl for students to access uploaded content
          isFavorited: false, // Will be calculated separately if needed
          bestScore,
          attemptsCount
        };
      });

      // Update total count to reflect deduplicated tests
      const deduplicatedTotal = unifiedTests.length;

      return {
        tests: testsWithDetails,
        pagination: {
          page,
          limit,
          total: deduplicatedTotal, // Use deduplicated count
          totalPages: Math.ceil(deduplicatedTotal / limit)
        }
      };
    } catch (error) {
      logger.error('Failed to get all tests', { error });
      throw error;
    }
  }

  /**
   * Start a test attempt
   */
  static async startTest(testId: string, userId: string): Promise<StartTestResponse> {
    try {
      // Get test
      const test = await prisma.test.findUnique({
        where: { id: testId },
        include: {
          questions: {
            orderBy: { order: 'asc' }
          }
        }
      });

      if (!test) {
        throw new NotFoundError('Test not found');
      }

      if (test.status !== TestStatus.PUBLISHED) {
        throw new ValidationError('Test is not published');
      }

      // Check user subscription tier
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { subscriptionTier: true }
      });

      if (!user) {
        throw new NotFoundError('User not found');
      }

      if (!this.hasAccessToTier(user.subscriptionTier, test.requiredTier)) {
        throw new AuthorizationError('Subscription upgrade required to take this test');
      }

      // Check max attempts
      if (test.maxAttempts) {
        const attemptCount = await prisma.testAttempt.count({
          where: {
            userId,
            testId,
            status: TestAttemptStatus.COMPLETED
          }
        });

        if (attemptCount >= test.maxAttempts) {
          throw new ValidationError(`Maximum attempts (${test.maxAttempts}) reached for this test`);
        }
      }

      // Check for existing in-progress attempt
      const existingAttempt = await prisma.testAttempt.findFirst({
        where: {
          userId,
          testId,
          status: TestAttemptStatus.IN_PROGRESS
        }
      });

      if (existingAttempt) {
        // Return existing attempt
        const questions = test.questions.map(q => ({
          id: q.id,
          questionText: q.questionText,
          questionTextEn: q.questionTextEn,
          type: q.type,
          options: q.options,
          points: q.points,
          order: q.order,
          level: q.level,
          category: q.category
        }));

        return {
          attemptId: existingAttempt.id,
          questions: questions as any,
          timeLimit: test.duration * 60 // Convert minutes to seconds
        };
      }

      // Create new attempt
      const attempt = await prisma.testAttempt.create({
        data: {
          userId,
          testId,
          status: TestAttemptStatus.IN_PROGRESS,
          startedAt: new Date()
        }
      });

      // Prepare questions (without correct answers)
      const questions = test.questions.map(q => ({
        id: q.id,
        questionText: q.questionText,
        questionTextEn: q.questionTextEn,
        type: q.type,
        options: q.options,
        points: q.points,
        order: q.order,
        level: q.level,
        category: q.category
      }));

      logger.info('Test attempt started', { testId, userId, attemptId: attempt.id });

      return {
        attemptId: attempt.id,
        questions: questions as any,
        timeLimit: test.duration * 60 // Convert minutes to seconds
      };
    } catch (error) {
      logger.error('Failed to start test', { testId, userId, error });
      throw error;
    }
  }

  /**
   * Submit test answers
   */
  static async submitTest(submitData: SubmitTestRequest, userId: string): Promise<{
    score: number;
    totalPoints: number;
    passed: boolean;
    feedback?: string;
  }> {
    try {
      const { attemptId, answers } = submitData;

      // Get attempt
      const attempt = await prisma.testAttempt.findUnique({
        where: { id: attemptId },
        include: {
          test: {
            include: {
              questions: true
            }
          }
        }
      });

      if (!attempt) {
        throw new NotFoundError('Test attempt not found');
      }

      if (attempt.userId !== userId) {
        throw new AuthorizationError('Access denied');
      }

      if (attempt.status !== TestAttemptStatus.IN_PROGRESS) {
        throw new ValidationError('Test attempt is not in progress');
      }

      // Calculate score
      let totalScore = 0;
      let totalPoints = 0;
      const questionAnswers = [];

      for (const question of attempt.test.questions) {
        const userAnswer = answers.find(a => a.questionId === question.id);
        totalPoints += question.points;

        console.log('🔍 Processing question:', {
          questionId: question.id,
          questionText: question.questionText,
          correctAnswer: question.correctAnswer,
          questionType: question.type,
          userAnswer: userAnswer?.answer,
          hasUserAnswer: !!userAnswer
        });

        if (userAnswer) {
          const isCorrect = this.checkAnswer(question.correctAnswer, userAnswer.answer, question.type);
          const pointsEarned = isCorrect ? question.points : 0;
          totalScore += pointsEarned;

          console.log('🔍 Answer evaluation result:', {
            questionId: question.id,
            isCorrect,
            pointsEarned,
            totalScore
          });

          // Create question answer record
          questionAnswers.push({
            attemptId,
            questionId: question.id,
            answer: userAnswer.answer,
            isCorrect,
            pointsEarned,
            timeSpent: userAnswer.timeSpent || 0
          });
        } else {
          console.log('🔍 No answer provided for question:', question.id);
          // No answer provided
          questionAnswers.push({
            attemptId,
            questionId: question.id,
            answer: null,
            isCorrect: false,
            pointsEarned: 0,
            timeSpent: 0
          });
        }
      }

      const scorePercentage = totalPoints > 0 ? (totalScore / totalPoints) * 100 : 0;
      const passed = scorePercentage >= attempt.test.passingScore;

      // Generate AI feedback if enabled (before updating attempt)
      let aiFeedback: string | undefined = undefined;
      if (attempt.test.hasAIFeedback) {
        try {
          aiFeedback = await this.generateAIFeedback(attempt, answers);
        } catch (aiError) {
          logger.warn('Failed to generate AI feedback', { attemptId, error: aiError });
          // Continue without AI feedback if generation fails
        }
      }

      // Calculer le temps exact pris par l'étudiant
      // Utiliser timeSpent envoyé par le frontend si disponible, sinon calculer depuis startedAt
      let finalTimeSpent: number
      if (submitData.timeSpent && submitData.timeSpent > 0) {
        // Utiliser le temps envoyé par le frontend (plus précis car arrêté au moment du submit)
        finalTimeSpent = submitData.timeSpent
      } else {
        // Fallback: calculer depuis startedAt
        finalTimeSpent = Math.floor((new Date().getTime() - attempt.startedAt.getTime()) / 1000)
      }

      // Update attempt with feedback
      await prisma.testAttempt.update({
        where: { id: attemptId },
        data: {
          status: TestAttemptStatus.COMPLETED,
          completedAt: new Date(),
          score: scorePercentage,
          timeSpent: finalTimeSpent, // Utiliser le temps exact
          answers: answers,
          feedback: aiFeedback
        }
      });

      // Award XP for test completion
      try {
        const XPService = require('./XpService').default;
        const StatisticsService = require('./StatisticsService').default;

        await XPService.awardTestCompletionXP(userId, attempt.testId, scorePercentage);
        await StatisticsService.incrementTestsCompleted(userId);

        // Update full statistics asynchronously
        StatisticsService.updateUserStatistics(userId).catch((err: any) => {
          logger.error('Failed to update user statistics', { userId, error: err.message });
        });
      } catch (xpError: any) {
        logger.error('Failed to award XP for test completion', {
          userId,
          testId: attempt.testId,
          score: scorePercentage,
          error: xpError.message
        });
        // Don't fail the test completion if XP award fails
      }

      // Create question answers
      await prisma.testQuestionAnswer.createMany({
        data: questionAnswers
      });

      // Update test completion count
      await prisma.test.update({
        where: { id: attempt.testId },
        data: {
          completionCount: {
            increment: 1
          },
          averageScore: {
            // This would need a more complex calculation in a real scenario
            set: scorePercentage
          }
        }
      });

      logger.info('Test submitted successfully', {
        testId: attempt.testId,
        userId,
        attemptId,
        score: scorePercentage
      });

      return {
        score: scorePercentage,
        totalPoints,
        passed,
        feedback: aiFeedback
      };
    } catch (error) {
      logger.error('Failed to submit test', { submitData, userId, error });
      throw error;
    }
  }

  /**
   * Generate AI feedback for test submission
   */
  private static async generateAIFeedback(attempt: any, answers: any[]): Promise<string> {
    try {
      // Build context for AI feedback
      const questionsContext = attempt.test.questions.map((q: any) => ({
        id: q.id,
        text: q.questionText,
        type: q.type,
        correctAnswer: q.correctAnswer
      }));

      const userAnswersContext = answers.map((a: any) => ({
        questionId: a.questionId,
        answer: a.answer
      }));

      const prompt = `
Tu es un professeur de français expérimenté et bienveillant. Analyse les réponses d'un étudiant à un test et fournis un retour constructif et encourageant.

Test: ${attempt.test.title}
Niveau: ${attempt.test.level}
Catégorie: ${attempt.test.category}

Questions et réponses:
${questionsContext.map((q: any, idx: number) => {
        const userAnswer = userAnswersContext.find((a: any) => a.questionId === q.id);
        return `Q${idx + 1}: ${q.text}
Réponse de l'étudiant: ${userAnswer?.answer || 'Pas de réponse'}
Réponse correcte: ${q.correctAnswer}`;
      }).join('\n\n')}

Fournis un retour constructif qui:
1. Félicite l'étudiant pour ses efforts
2. Identifie les points forts
3. Suggère les domaines à améliorer
4. Donne des conseils pratiques pour progresser
5. Encourage l'étudiant à continuer

Réponds en français, de manière bienveillante et motivante.
      `;

      const feedback = await AIService.generateContent(prompt);
      return feedback;
    } catch (error) {
      logger.error('Error generating AI feedback', { error });
      throw error;
    }
  }

  /**
   * Get user's test attempts
   */
  static async getUserTestAttempts(
    userId: string,
    pagination: PaginationParams
  ): Promise<{
    attempts: any[];
    pagination: {
      page: number;
      limit: number;
      total: number;
      totalPages: number;
    };
  }> {
    try {
      const { page = 1, limit = 10, sortBy = 'createdAt', sortOrder = 'desc' } = pagination;

      // Get total count
      const total = await prisma.testAttempt.count({
        where: { userId }
      });

      // Get attempts
      const attempts = await prisma.testAttempt.findMany({
        where: { userId },
        include: {
          test: {
            select: {
              id: true,
              title: true,
              type: true,
              level: true,
              category: true,
              passingScore: true
            }
          }
        },
        orderBy: { [sortBy]: sortOrder },
        skip: (page - 1) * limit,
        take: limit
      });

      const totalPages = Math.ceil(total / limit);

      return {
        attempts,
        pagination: {
          page,
          limit,
          total,
          totalPages
        }
      };
    } catch (error) {
      logger.error('Failed to get user test attempts', { userId, error });
      throw error;
    }
  }

  /**
   * Tâche 3.1 & 3.2: Get comprehensive test history with progression
   * Returns all test attempts with progression data
   */
  static async getUserTestHistory(
    userId: string,
    filters?: {
      testId?: string;
      startDate?: Date;
      endDate?: Date;
      minScore?: number;
      maxScore?: number;
      category?: string;
    }
  ): Promise<any> {
    try {
      // Build where clause
      const where: any = {
        userId,
        status: TestAttemptStatus.COMPLETED
      };

      if (filters?.testId) {
        where.testId = filters.testId;
      }

      if (filters?.startDate || filters?.endDate) {
        where.completedAt = {};
        if (filters.startDate) {
          where.completedAt.gte = filters.startDate;
        }
        if (filters.endDate) {
          where.completedAt.lte = filters.endDate;
        }
      }

      // Get all completed attempts
      const attempts = await prisma.testAttempt.findMany({
        where,
        include: {
          test: {
            select: {
              id: true,
              title: true,
              type: true,
              level: true,
              category: true,
              passingScore: true,
              questions: {
                select: {
                  id: true,
                  type: true,
                  category: true,
                  points: true
                }
              }
            }
          },
          questions: {
            include: {
              question: {
                select: {
                  id: true,
                  type: true,
                  category: true,
                  points: true
                }
              }
            }
          }
        },
        orderBy: { completedAt: 'desc' }
      });

      // Calculate progression data
      const progressionData: any[] = [];
      const testGroups: Record<string, any[]> = {};
      const sectionProgress: Record<string, number[]> = {};

      attempts.forEach((attempt, index) => {
        const totalPoints = attempt.test.questions.reduce((sum, q) => sum + q.points, 0);
        const earnedPoints = attempt.questions.reduce((sum, qa) =>
          sum + (qa.isCorrect ? (qa.question?.points || 0) : 0), 0
        );
        const percentage = totalPoints > 0 ? Math.round((earnedPoints / totalPoints) * 100) : 0;

        // Group by test
        if (!testGroups[attempt.testId]) {
          testGroups[attempt.testId] = [];
        }
        testGroups[attempt.testId].push({
          attemptId: attempt.id,
          score: percentage,
          date: attempt.completedAt,
          earnedPoints,
          totalPoints
        });

        // Track section progress
        const sectionScores: Record<string, { correct: number; total: number }> = {};
        attempt.questions.forEach(qa => {
          const section = (qa.question?.category as any) || (qa.question?.type as any) || 'Autre';
          if (!sectionScores[section]) {
            sectionScores[section] = { correct: 0, total: 0 };
          }
          sectionScores[section].total += qa.question?.points || 0;
          if (qa.isCorrect) {
            sectionScores[section].correct += qa.question?.points || 0;
          }
        });

        Object.keys(sectionScores).forEach(section => {
          if (!sectionProgress[section]) {
            sectionProgress[section] = [];
          }
          const sectionPercentage = sectionScores[section].total > 0
            ? Math.round((sectionScores[section].correct / sectionScores[section].total) * 100)
            : 0;
          sectionProgress[section].push(sectionPercentage);
        });

        progressionData.push({
          attemptId: attempt.id,
          testId: attempt.testId,
          testTitle: attempt.test.title,
          testCategory: attempt.test.category,
          testLevel: attempt.test.level,
          score: percentage,
          date: attempt.completedAt?.toISOString() || attempt.startedAt.toISOString(),
          earnedPoints,
          totalPoints,
          correctAnswers: attempt.questions.filter(qa => qa.isCorrect).length,
          totalQuestions: attempt.questions.length,
          duration: attempt.timeSpent || 0
        });
      });

      // Tâche 3.2: Calculate progression trends
      const progressionTrends: Record<string, any> = {};
      Object.keys(testGroups).forEach(testId => {
        const testAttempts = testGroups[testId].sort((a, b) =>
          new Date(a.date).getTime() - new Date(b.date).getTime()
        );

        if (testAttempts.length > 1) {
          const firstScore = testAttempts[0].score;
          const lastScore = testAttempts[testAttempts.length - 1].score;
          const improvement = lastScore - firstScore;
          const trend = improvement > 0 ? 'improving' : improvement < 0 ? 'declining' : 'stable';

          progressionTrends[testId] = {
            attempts: testAttempts.length,
            firstScore,
            lastScore,
            improvement,
            trend,
            averageScore: Math.round(testAttempts.reduce((sum, a) => sum + a.score, 0) / testAttempts.length),
            bestScore: Math.max(...testAttempts.map(a => a.score)),
            progression: testAttempts.map(a => ({ date: a.date, score: a.score }))
          };
        }
      });

      // Tâche 3.3: Calculate global statistics
      const totalAttempts = attempts.length;
      const averageScore = totalAttempts > 0
        ? Math.round(progressionData.reduce((sum, d) => sum + d.score, 0) / totalAttempts)
        : 0;
      const bestScore = progressionData.length > 0
        ? Math.max(...progressionData.map(d => d.score))
        : 0;

      // Calculate success rate (score >= passing score)
      const passedAttempts = attempts.filter(attempt => {
        const totalPoints = attempt.test.questions.reduce((sum, q) => sum + q.points, 0);
        const earnedPoints = attempt.questions.reduce((sum, qa) =>
          sum + (qa.isCorrect ? (qa.question?.points || 0) : 0), 0
        );
        const percentage = totalPoints > 0 ? Math.round((earnedPoints / totalPoints) * 100) : 0;
        return percentage >= (attempt.test.passingScore || 60);
      }).length;

      const successRate = totalAttempts > 0
        ? Math.round((passedAttempts / totalAttempts) * 100)
        : 0;

      // Calculate average progression (improvement over time)
      let averageProgression = 0;
      if (Object.keys(progressionTrends).length > 0) {
        const improvements = Object.values(progressionTrends)
          .map((t: any) => t.improvement)
          .filter(i => !isNaN(i));
        if (improvements.length > 0) {
          averageProgression = Math.round(
            improvements.reduce((sum, i) => sum + i, 0) / improvements.length
          );
        }
      }

      return {
        attempts: progressionData,
        statistics: {
          totalAttempts,
          averageScore,
          bestScore,
          successRate,
          averageProgression,
          totalTests: Object.keys(testGroups).length
        },
        progressionTrends,
        sectionProgress: Object.keys(sectionProgress).map(section => ({
          section,
          scores: sectionProgress[section],
          average: sectionProgress[section].length > 0
            ? Math.round(sectionProgress[section].reduce((sum, s) => sum + s, 0) / sectionProgress[section].length)
            : 0,
          trend: sectionProgress[section].length > 1
            ? (sectionProgress[section][sectionProgress[section].length - 1] - sectionProgress[section][0] > 0 ? 'improving' : 'stable')
            : 'stable'
        }))
      };
    } catch (error) {
      logger.error('Failed to get user test history', { userId, error });
      throw error;
    }
  }

  /**
   * Check if answer is correct
   */
  private static checkAnswer(correctAnswer: any, userAnswer: any, questionType: string): boolean {
    console.log('🔍 Checking answer:', { correctAnswer, userAnswer, questionType, correctAnswerType: typeof correctAnswer, userAnswerType: typeof userAnswer });

    switch (questionType) {
      case 'multiple-choice':
        // Handle type conversion for multiple choice questions
        // correctAnswer might be stored as number (index) or string
        // userAnswer might be sent as string from frontend
        const correctNum = typeof correctAnswer === 'string' ? parseInt(correctAnswer) : correctAnswer;
        const userNum = typeof userAnswer === 'string' ? parseInt(userAnswer) : userAnswer;
        const correctStr = String(correctAnswer);
        const userStr = String(userAnswer);

        console.log('🔍 Multiple choice comparison:', { correctNum, userNum, correctStr, userStr });

        // Try both numeric and string comparison
        return correctNum === userNum || correctStr === userStr;

      case 'true-false':
        // Handle boolean/string conversion for true-false questions
        const correctBool = typeof correctAnswer === 'string' ? correctAnswer.toLowerCase() === 'true' : correctAnswer;
        const userBool = typeof userAnswer === 'string' ? userAnswer.toLowerCase() === 'true' : userAnswer;
        const correctBoolStr = String(correctAnswer).toLowerCase();
        const userBoolStr = String(userAnswer).toLowerCase();

        console.log('🔍 True-false comparison:', { correctBool, userBool, correctBoolStr, userBoolStr });

        return correctBool === userBool || correctBoolStr === userBoolStr;

      case 'fill-blank':
        if (typeof correctAnswer === 'string' && typeof userAnswer === 'string') {
          return correctAnswer.toLowerCase().trim() === userAnswer.toLowerCase().trim();
        }
        return correctAnswer === userAnswer;

      case 'essay':
        // For essay questions, manual grading would be required
        // For now, return false (needs manual review)
        return false;

      default:
        console.log('🔍 Unknown question type:', questionType);
        return false;
    }
  }

  /**
   * Add questions to a test
   */
  static async addQuestionsToTest(testId: string, questions: any[], userId: string) {
    try {
      // Verify test exists and user has permission
      const test = await prisma.test.findUnique({
        where: { id: testId },
        include: { createdBy: true }
      });

      if (!test) {
        throw new NotFoundError('Test not found');
      }

      if (test.createdById !== userId) {
        throw new AuthorizationError('Access denied. You can only add questions to your own tests.');
      }

      // Add questions
      const createdQuestions = await Promise.all(
        questions.map((question, index) =>
          prisma.testQuestion.create({
            data: {
              testId,
              questionText: question.questionText,
              questionTextEn: question.questionTextEn,
              type: question.type,
              options: question.options,
              correctAnswer: question.correctAnswer,
              points: question.points || 1,
              explanation: question.explanation,
              explanationEn: question.explanationEn,
              order: question.order || index + 1,
              level: question.level || test.level,
              category: question.category || test.category
            }
          })
        )
      );

      return { questions: createdQuestions };
    } catch (error) {
      logger.error('Error adding questions to test', { error, testId, userId });
      throw error;
    }
  }

  /**
   * Get questions for a test
   */
  static async getTestQuestions(testId: string, userId: string) {
    try {
      // Verify test exists and user has permission
      const test = await prisma.test.findUnique({
        where: { id: testId },
        include: { createdBy: true }
      });

      if (!test) {
        throw new NotFoundError('Test not found');
      }

      if (test.createdById !== userId) {
        throw new AuthorizationError('Access denied. You can only view questions for your own tests.');
      }

      const questions = await prisma.testQuestion.findMany({
        where: { testId },
        orderBy: { order: 'asc' }
      });

      return questions;
    } catch (error) {
      logger.error('Error getting test questions', { error, testId, userId });
      throw error;
    }
  }

  /**
   * Update a test question
   */
  static async updateTestQuestion(testId: string, questionId: string, questionData: any, userId: string) {
    try {
      // Verify test exists and user has permission
      const test = await prisma.test.findUnique({
        where: { id: testId },
        include: { createdBy: true }
      });

      if (!test) {
        throw new NotFoundError('Test not found');
      }

      if (test.createdById !== userId) {
        throw new AuthorizationError('Access denied. You can only update questions for your own tests.');
      }

      // Update question
      const question = await prisma.testQuestion.update({
        where: { id: questionId, testId },
        data: questionData
      });

      return question;
    } catch (error) {
      logger.error('Error updating test question', { error, testId, questionId, userId });
      throw error;
    }
  }

  /**
   * Delete a test question
   */
  static async deleteTestQuestion(testId: string, questionId: string, userId: string) {
    try {
      // Verify test exists and user has permission
      const test = await prisma.test.findUnique({
        where: { id: testId },
        include: { createdBy: true }
      });

      if (!test) {
        throw new NotFoundError('Test not found');
      }

      if (test.createdById !== userId) {
        throw new AuthorizationError('Access denied. You can only delete questions from your own tests.');
      }

      // Delete question
      await prisma.testQuestion.delete({
        where: { id: questionId, testId }
      });

      return true;
    } catch (error) {
      logger.error('Error deleting test question', { error, testId, questionId, userId });
      throw error;
    }
  }

  /**
   * Check if user has access to subscription tier
   */
  private static hasAccessToTier(userTier: SubscriptionTier, requiredTier: SubscriptionTier): boolean {
    const tierHierarchy = {
      [SubscriptionTier.FREE]: 0,
      [SubscriptionTier.ESSENTIAL]: 1,
      [SubscriptionTier.PREMIUM]: 2,
      [SubscriptionTier.PRO]: 3
    };

    return tierHierarchy[userTier] >= tierHierarchy[requiredTier];
  }

  /**
   * Get test results with correct answers for a specific test
   */
  static async getTestResults(testId: string, userId: string): Promise<any> {
    try {
      // Get the latest completed attempt for this test by this user
      const attempt = await prisma.testAttempt.findFirst({
        where: {
          testId,
          userId,
          status: TestAttemptStatus.COMPLETED
        },
        include: {
          test: {
            include: {
              questions: {
                orderBy: { order: 'asc' }
              }
            }
          },
          questions: {
            include: {
              question: true
            }
          }
        },
        orderBy: { completedAt: 'desc' }
      });

      if (!attempt) {
        throw new NotFoundError('No completed test attempt found');
      }

      // Format the results with correct answers
      const questions = attempt.test.questions.map(question => {
        const userAnswer = attempt.questions.find(a => a.questionId === question.id);

        return {
          id: question.id,
          questionText: question.questionText,
          type: question.type,
          options: question.options,
          correctAnswer: question.correctAnswer,
          userAnswer: userAnswer?.answer || null,
          isCorrect: userAnswer?.isCorrect || false,
          points: question.points,
          explanation: question.explanation
        };
      });

      return {
        id: attempt.id,
        testId: attempt.testId,
        testTitle: attempt.test.title,
        testDescription: attempt.test.description || '',
        score: attempt.score || 0,
        maxScore: attempt.test.questions.reduce((sum, q) => sum + q.points, 0),
        percentage: attempt.score || 0,
        status: attempt.status,
        startedAt: attempt.startedAt.toISOString(),
        completedAt: attempt.completedAt?.toISOString() || '',
        duration: attempt.timeSpent || 0,
        correctAnswers: questions.filter(q => q.isCorrect).length,
        totalQuestions: questions.length,
        questions
      };
    } catch (error) {
      logger.error('Failed to get test results', { testId, userId, error });
      throw error;
    }
  }

  /**
   * Get comprehensive test analysis for a test attempt
   * Tâche 3.1: Calcul d'analyse complète
   */
  static async getTestAnalysis(attemptId: string, userId: string): Promise<any> {
    try {
      const attempt = await prisma.testAttempt.findUnique({
        where: { id: attemptId },
        include: {
          test: {
            include: {
              questions: {
                orderBy: { order: 'asc' }
              }
            }
          },
          questions: {
            include: {
              question: true
            }
          }
        }
      });

      if (!attempt) {
        throw new NotFoundError('Test attempt not found');
      }

      if (attempt.userId !== userId) {
        throw new AuthorizationError('Access denied');
      }

      if (attempt.status !== TestAttemptStatus.COMPLETED) {
        throw new ValidationError('Test attempt is not completed');
      }

      // Calculate overall statistics
      const totalQuestions = attempt.test.questions.length;
      const correctAnswers = attempt.questions.filter(qa => qa.isCorrect).length;
      const totalPoints = attempt.test.questions.reduce((sum, q) => sum + q.points, 0);
      const earnedPoints = attempt.questions.reduce((sum, qa) =>
        sum + (qa.isCorrect ? (qa.question?.points || 0) : 0), 0
      );
      const overallScore = totalPoints > 0 ? Math.round((earnedPoints / totalPoints) * 100) : 0;
      const averageTimePerQuestion = attempt.timeSpent && totalQuestions > 0
        ? Math.round(attempt.timeSpent / totalQuestions)
        : 0;

      // Group questions by section/type
      const questionsBySection: Record<string, any[]> = {};
      attempt.test.questions.forEach(question => {
        const section = (question as any).section || question.type || question.category || 'Autre';
        if (!questionsBySection[section]) {
          questionsBySection[section] = [];
        }
        const userAnswer = attempt.questions.find(a => a.questionId === question.id);
        questionsBySection[section].push({
          question,
          userAnswer,
          isCorrect: userAnswer?.isCorrect || false
        });
      });

      // Tâche 2.7: Calculate enriched scores by section with detailed statistics
      const sectionScores: Record<string, any> = {};
      const incorrectQuestionsBySection: Record<string, any[]> = {};
      const timeBySection: Record<string, number[]> = {};
      const timeByQuestion: Array<{ questionId: string; questionText: string; timeSpent: number; isCorrect: boolean }> = [];

      Object.keys(questionsBySection).forEach(section => {
        const sectionQuestions = questionsBySection[section];
        const sectionTotalPoints = sectionQuestions.reduce((sum, item) =>
          sum + (item.question.points || 0), 0
        );
        const sectionEarnedPoints = sectionQuestions.reduce((sum, item) =>
          sum + (item.isCorrect ? (item.question.points || 0) : 0), 0
        );
        const sectionScore = sectionTotalPoints > 0
          ? Math.round((sectionEarnedPoints / sectionTotalPoints) * 100)
          : 0;
        const sectionCorrect = sectionQuestions.filter(item => item.isCorrect).length;
        const sectionTotal = sectionQuestions.length;

        // Tâche 2.7: Taux de réussite par section
        const successRate = sectionTotal > 0
          ? Math.round((sectionCorrect / sectionTotal) * 100)
          : 0;

        // Tâche 2.7: Questions mal répondues avec explications
        const incorrectQuestions = sectionQuestions
          .filter(item => !item.isCorrect)
          .map(item => ({
            questionId: item.question.id,
            questionText: item.question.questionText?.substring(0, 100) || 'Question',
            correctAnswer: item.question.correctAnswer,
            userAnswer: item.userAnswer?.answer || null,
            explanation: item.question.explanation || null,
            points: item.question.points || 0
          }));

        incorrectQuestionsBySection[section] = incorrectQuestions;

        // Tâche 2.7: Temps moyen par section (si disponible)
        const sectionTimes: number[] = [];
        sectionQuestions.forEach(item => {
          const userAnswer = attempt.questions.find(a => a.questionId === item.question.id);
          if (userAnswer?.timeSpent) {
            sectionTimes.push(userAnswer.timeSpent);
            // Tâche 2.7: Temps par question
            timeByQuestion.push({
              questionId: item.question.id,
              questionText: item.question.questionText?.substring(0, 80) || 'Question',
              timeSpent: userAnswer.timeSpent,
              isCorrect: item.isCorrect
            });
          }
        });

        const avgTimePerSection = sectionTimes.length > 0
          ? Math.round(sectionTimes.reduce((sum, t) => sum + t, 0) / sectionTimes.length)
          : 0;

        timeBySection[section] = sectionTimes;

        sectionScores[section] = {
          score: sectionScore,
          correct: sectionCorrect,
          total: sectionTotal,
          totalPoints: sectionTotalPoints,
          earnedPoints: sectionEarnedPoints,
          successRate: successRate, // Tâche 2.7: Taux de réussite
          averageTime: avgTimePerSection, // Tâche 2.7: Temps moyen
          incorrectCount: incorrectQuestions.length
        };
      });

      // Identify strengths (sections >= 70%)
      const strengths = Object.keys(sectionScores)
        .filter(section => sectionScores[section].score >= 70)
        .map(section => ({
          section,
          score: sectionScores[section].score,
          correct: sectionScores[section].correct,
          total: sectionScores[section].total
        }));

      // Identify weaknesses (sections < 50%)
      const weaknesses = Object.keys(sectionScores)
        .filter(section => sectionScores[section].score < 50)
        .map(section => ({
          section,
          score: sectionScores[section].score,
          correct: sectionScores[section].correct,
          total: sectionScores[section].total
        }));

      // Tâche 2.7: Identifier questions lentes (> 2x temps moyen) - DOIT être avant les recommandations
      const slowQuestions = timeByQuestion
        .filter(q => q.timeSpent > averageTimePerQuestion * 2)
        .sort((a, b) => b.timeSpent - a.timeSpent)
        .slice(0, 5); // Top 5 questions les plus lentes

      // Tâche 2.8: Générer recommandations personnalisées avancées (3 conseils ciblés)
      const recommendations: string[] = [];

      // Recommandation 1: Basée sur la section la plus faible
      if (weaknesses.length > 0) {
        const weakestSection = weaknesses.sort((a, b) => a.score - b.score)[0];
        const incorrectCount = incorrectQuestionsBySection[weakestSection.section]?.length || 0;

        // Analyser le type d'erreurs dans cette section
        const sectionIncorrect = incorrectQuestionsBySection[weakestSection.section] || [];
        const hasExplanations = sectionIncorrect.filter(q => q.explanation).length;

        let recommendation1 = `Concentrez-vous sur "${weakestSection.section}" (${weakestSection.score}%). `;
        recommendation1 += `Vous avez répondu correctement à ${weakestSection.correct}/${weakestSection.total} questions. `;

        if (incorrectCount > 0) {
          recommendation1 += `Sur les ${incorrectCount} questions incorrectes, `;
          if (hasExplanations > 0) {
            recommendation1 += `relisez attentivement les explications fournies pour comprendre vos erreurs. `;
          }
          recommendation1 += `Pratiquez davantage ce type de questions en vous concentrant sur les concepts que vous avez manqués.`;
        } else {
          recommendation1 += `Pratiquez davantage ce type de questions pour améliorer votre score.`;
        }

        recommendations.push(recommendation1);
      }

      // Recommandation 2: Basée sur le score global et patterns d'erreurs
      if (overallScore < 60) {
        const errorPattern = incorrectQuestionsBySection;
        const totalIncorrect = Object.values(errorPattern).reduce((sum, arr) => sum + arr.length, 0);

        let recommendation2 = `Votre score global est de ${overallScore}%. `;
        if (totalIncorrect > totalQuestions * 0.5) {
          recommendation2 += `Vous avez des difficultés sur plus de la moitié des questions. `;
          recommendation2 += `Revoyez les bases fondamentales et pratiquez régulièrement avec des exercices de niveau progressif. `;
          recommendation2 += `Commencez par les concepts de base avant de passer aux questions plus complexes.`;
        } else {
          recommendation2 += `Vous avez des difficultés sur ${totalIncorrect} questions. `;
          recommendation2 += `Identifiez les types de questions qui vous posent problème et concentrez-vous sur ces domaines. `;
          recommendation2 += `Pratiquez régulièrement pour améliorer vos compétences.`;
        }

        recommendations.push(recommendation2);
      } else if (overallScore >= 80) {
        recommendations.push(
          `Excellent travail ! Votre score de ${overallScore}% montre une bonne maîtrise. ` +
          `Continuez à pratiquer pour maintenir ce niveau et viser l'excellence. ` +
          `Concentrez-vous sur les quelques questions incorrectes pour atteindre la perfection.`
        );
      } else {
        const improvementAreas = weaknesses.length;
        let recommendation2 = `Bon score de ${overallScore}%. `;
        if (improvementAreas > 0) {
          recommendation2 += `Vous avez ${improvementAreas} section${improvementAreas > 1 ? 's' : ''} à améliorer. `;
          recommendation2 += `Identifiez vos points faibles et concentrez-vous sur leur amélioration. `;
          recommendation2 += `Avec un peu plus de pratique, vous pouvez facilement atteindre 80%+.`;
        } else {
          recommendation2 += `Vous êtes sur la bonne voie. `;
          recommendation2 += `Continuez à pratiquer pour consolider vos acquis et améliorer encore votre score.`;
        }

        recommendations.push(recommendation2);
      }

      // Recommandation 3: Basée sur la gestion du temps et les questions lentes
      if (averageTimePerQuestion > 120) {
        const slowCount = slowQuestions.length;
        let recommendation3 = `Gestion du temps : Vous avez pris en moyenne ${Math.round(averageTimePerQuestion / 60)} minutes par question. `;

        if (slowCount > 0) {
          recommendation3 += `Vous avez ${slowCount} question${slowCount > 1 ? 's' : ''} qui ont pris beaucoup plus de temps que la moyenne. `;
          recommendation3 += `Pour ces questions difficiles, ne passez pas trop de temps. `;
          recommendation3 += `Si vous bloquez, passez à la suivante et revenez-y à la fin. `;
        }

        recommendation3 += `Essayez de gérer votre temps plus efficacement : `;
        recommendation3 += `allouez un temps maximum par question et gardez du temps pour relire vos réponses à la fin.`;

        recommendations.push(recommendation3);
      } else if (slowQuestions.length > 0) {
        recommendations.push(
          `Vous avez bien géré votre temps globalement, mais ${slowQuestions.length} question${slowQuestions.length > 1 ? 's' : ''} a/ont pris beaucoup plus de temps. ` +
          `Identifiez pourquoi ces questions vous ont pris plus de temps et travaillez sur ces points spécifiques.`
        );
      }

      // Limiter à 3 recommandations maximum (Tâche 2.8)
      return recommendations.slice(0, 3);

      // Calculate success rate by question type
      const questionsByType: Record<string, any[]> = {};
      attempt.test.questions.forEach(question => {
        const type = question.type || 'Autre';
        if (!questionsByType[type]) {
          questionsByType[type] = [];
        }
        const userAnswer = attempt.questions.find(a => a.questionId === question.id);
        questionsByType[type].push({
          isCorrect: userAnswer?.isCorrect || false
        });
      });

      const typeSuccessRates: Record<string, number> = {};
      Object.keys(questionsByType).forEach(type => {
        const typeQuestions = questionsByType[type];
        const typeCorrect = typeQuestions.filter(q => q.isCorrect).length;
        typeSuccessRates[type] = typeQuestions.length > 0
          ? Math.round((typeCorrect / typeQuestions.length) * 100)
          : 0;
      });

      // Note: slowQuestions est déjà déclaré avant les recommandations (ligne ~1639)

      return {
        overallScore,
        totalQuestions,
        correctAnswers,
        totalPoints,
        earnedPoints,
        duration: attempt.timeSpent || 0,
        averageTimePerQuestion,
        sectionScores,
        strengths,
        weaknesses,
        recommendations,
        typeSuccessRates,
        completedAt: attempt.completedAt?.toISOString() || '',
        // Tâche 2.7: Données enrichies
        incorrectQuestionsBySection,
        timeBySection,
        timeByQuestion,
        slowQuestions
      };
    } catch (error) {
      logger.error('Failed to get test analysis', { attemptId, userId, error });
      throw error;
    }
  }

  /**
   * Delete a test (Manager/Admin only)
   * Deletes test from database and associated files from Cloudinary
   */
  static async deleteTest(
    testId: string,
    userId: string,
    userRole: UserRole
  ): Promise<void> {
    try {
      // Check authorization
      if (![UserRole.ADMIN, UserRole.SENIOR_MANAGER, UserRole.JUNIOR_MANAGER].includes(userRole as any)) {
        throw new AuthorizationError('Access denied. Manager role required.');
      }

      // Get test to check ownership and get file URLs
      const test = await prisma.test.findUnique({
        where: { id: testId },
        include: {
          questions: {
            select: { id: true, fileUrl: true }
          }
        }
      });

      if (!test) {
        throw new NotFoundError('Test not found');
      }

      // Check ownership (Junior managers can only delete their own tests)
      if (userRole === UserRole.JUNIOR_MANAGER && test.createdById !== userId) {
        throw new AuthorizationError('You can only delete tests you created');
      }

      // Extract Cloudinary public ID from test image URL
      if (test.image) {
        try {
          // Extract public ID from Cloudinary URL
          // Format: https://res.cloudinary.com/{cloud_name}/{resource_type}/{type}/v{version}/{public_id}.{format}
          const imageUrl = test.image;
          const publicIdMatch = imageUrl.match(/\/(?:v\d+\/)?([^\/]+)\.(jpg|jpeg|png|gif|webp)$/);

          if (publicIdMatch) {
            const publicId = publicIdMatch[1];
            // Remove version prefix if present
            const cleanPublicId = publicId.replace(/^v\d+\//, '');
            await CloudinaryService.deleteFile(cleanPublicId, 'image');
            logger.info('Test image deleted from Cloudinary', { testId, publicId: cleanPublicId });
          }
        } catch (cloudinaryError) {
          // Log but don't fail if Cloudinary deletion fails
          logger.warn('Failed to delete test image from Cloudinary', {
            testId,
            image: test.image,
            error: cloudinaryError
          });
        }
      }

      // Delete question files from Cloudinary if any
      for (const question of test.questions) {
        if (question.fileUrl) {
          try {
            const fileUrl = question.fileUrl as string;
            const publicIdMatch = fileUrl.match(/\/(?:v\d+\/)?([^\/]+)\.(pdf|doc|docx)$/);

            if (publicIdMatch) {
              const publicId = publicIdMatch[1];
              const cleanPublicId = publicId.replace(/^v\d+\//, '');
              await CloudinaryService.deleteFile(cleanPublicId, 'raw');
              logger.info('Question file deleted from Cloudinary', { testId, questionId: question.id, publicId: cleanPublicId });
            }
          } catch (cloudinaryError) {
            logger.warn('Failed to delete question file from Cloudinary', {
              testId,
              questionId: question.id,
              fileUrl: question.fileUrl,
              error: cloudinaryError
            });
          }
        }
      }

      // Delete test from database (cascade will handle questions, attempts, etc.)
      await prisma.test.delete({
        where: { id: testId }
      });

      logger.info('Test deleted successfully', { testId, deletedBy: userId });
    } catch (error) {
      logger.error('Failed to delete test', { testId, userId, error });
      throw error;
    }
  }
}
