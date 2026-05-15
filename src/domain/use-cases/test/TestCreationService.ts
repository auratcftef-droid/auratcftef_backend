import { prisma } from '@infrastructure/prisma/connection';
import {
    NotFoundError,
    ValidationError,
    AuthorizationError
} from '@interfaces/http/middleware/errorHandler';
import {
    TestWithDetails,
    CreateTestRequest,
    PaginationParams,
    FilterParams
} from '@shared/types';
import { UserRole, SubscriptionTier, TestAttemptStatus, TestStatus, CourseLevel } from '@prisma/client';
import { logger } from '@shared/utils/logger';
import { getRandomTestImage } from '@shared/utils/testImages';
import { CloudinaryService } from '../CloudinaryService';

export class TestCreationService {
    /**
     * Create a new test (Manager/Admin only)
     */
    static async createTest(
        testData: CreateTestRequest,
        createdById: string,
        creatorRole: UserRole
    ): Promise<TestWithDetails> {
        try {
            if (![UserRole.ADMIN, UserRole.SENIOR_MANAGER, UserRole.JUNIOR_MANAGER].includes(creatorRole as any)) {
                throw new AuthorizationError('Access denied. Manager role required.');
            }

            const testImage = testData.image || getRandomTestImage(testData.category);

            const test = await prisma.test.create({
                data: {
                    ...testData,
                    image: testImage,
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
            if (![UserRole.ADMIN, UserRole.SENIOR_MANAGER, UserRole.JUNIOR_MANAGER].includes(creatorRole as any)) {
                throw new AuthorizationError('Access denied. Manager role required.');
            }

            const result = await prisma.$transaction(async (tx) => {
                const testDataWithFileUrl = testData as any;
                const fileUrl = testDataWithFileUrl.fileUrl;
                const tags = testData.tags || [];
                const testImage = testData.image || getRandomTestImage(testData.category);

                const levels = testData.levels || [testData.level];
                const subscriptions = testData.subscriptions || [testData.requiredTier];
                const disableVariants = testData.disableVariants === true;

                const test = await tx.test.create({
                    data: {
                        title: testData.title,
                        description: testData.description,
                        type: testData.type,
                        level: testData.level,
                        category: testData.category,
                        requiredTier: testData.requiredTier,
                        availableLevels: levels.length > 1 ? levels : null as any,
                        availableSubscriptions: subscriptions.length > 1 ? subscriptions : null as any,
                        duration: testData.duration,
                        questionCount: testData.questionCount,
                        difficulty: testData.difficulty,
                        passingScore: testData.passingScore,
                        tags: tags,
                        image: testImage,
                        ...(fileUrl ? { fileUrl } : {}),
                        aiPowered: testData.aiPowered || false,
                        hasAIFeedback: testData.hasAIFeedback || false,
                        isOfficial: testData.isOfficial || false,
                        createdById,
                        status: TestStatus.PUBLISHED,
                        isPublished: true
                    }
                });

                if (questionsData && questionsData.length > 0) {
                    logger.info('Creating questions', {
                        testId: test.id,
                        questionCount: questionsData.length,
                        firstQuestion: questionsData[0]
                    });

                    const questionsToCreate = await Promise.all(questionsData.map(async (question, index) => {
                        let optionsJson: any = null;
                        if (question.options) {
                            if (Array.isArray(question.options)) {
                                optionsJson = { choices: question.options, section: question.section || null };
                            } else if (typeof question.options === 'object') {
                                optionsJson = { ...question.options, section: question.section || question.options.section || null };
                            } else {
                                logger.warn('Invalid options format', { questionIndex: index, options: question.options });
                                optionsJson = { choices: [], section: question.section || null };
                            }
                        } else if (question.section) {
                            optionsJson = { choices: [], section: question.section };
                        }

                        const writingConstraints = {
                            minWords: question.minWords ?? null,
                            maxWords: question.maxWords ?? null,
                            writingType: question.writingType ?? null
                        };

                        const hasWritingConstraints = Object.values(writingConstraints).some(value => value !== null && value !== undefined);

                        if (hasWritingConstraints) {
                            if (!optionsJson || typeof optionsJson !== 'object') {
                                optionsJson = { choices: Array.isArray(question.options) ? question.options : [], section: question.section || null };
                            }
                            optionsJson = { ...optionsJson, writingConstraints, section: optionsJson.section ?? question.section ?? null };
                        }

                        let correctAnswerJson: any;
                        if (question.correctAnswer !== undefined && question.correctAnswer !== null) {
                            correctAnswerJson = question.correctAnswer;
                        } else {
                            if (question.type === 'fill-in-the-blank') {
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

                        const category = question.category || testData.category;
                        const level = question.level || testData.level;

                        // Handle passage file upload to Cloudinary
                        let passageFileUrl = question.fileUrl || null;
                        if (question.passageFile && typeof question.passageFile === 'object') {
                            try {
                                const uploadResult = await CloudinaryService.uploadBuffer(
                                    Buffer.from(question.passageFile.buffer),
                                    {
                                        folder: 'test-passages',
                                        resource_type: 'raw',
                                        public_id: `passage-${test.id}-${index}`
                                    }
                                );
                                passageFileUrl = uploadResult.secure_url;
                                logger.info('Passage file uploaded to Cloudinary', { questionIndex: index, url: passageFileUrl });
                            } catch (error) {
                                logger.error('Failed to upload passage file to Cloudinary', { error, questionIndex: index });
                            }
                        }

                        logger.info('Question data prepared', { index, questionText: question.questionText?.substring(0, 50), type: question.type, optionsIsArray: Array.isArray(optionsJson), correctAnswerType: typeof correctAnswerJson, category, level, hasPassage: !!question.passage, hasFileUrl: !!passageFileUrl });

                        return {
                            testId: test.id,
                            questionText: question.questionText,
                            type: question.type,
                            options: optionsJson,
                            correctAnswer: correctAnswerJson,
                            points: question.points || 1,
                            explanation: question.explanation || null,
                            passage: question.passage || null,
                            fileUrl: passageFileUrl,
                            order: question.order || index + 1,
                            level: level,
                            category: category
                        };
                    }));

                    await tx.testQuestion.createMany({ data: questionsToCreate });
                    logger.info('Questions created successfully', { testId: test.id, questionCount: questionsToCreate.length });
                }

                if (!disableVariants && (levels.length > 1 || subscriptions.length > 1)) {
                    const variants = [];
                    for (const level of levels) {
                        for (const subscription of subscriptions) {
                            if (level === testData.level && subscription === testData.requiredTier) continue;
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
                                createdById,
                                status: TestStatus.PUBLISHED,
                                isPublished: true
                            });
                        }
                    }

                    if (!testData.disableVariants && variants.length > 0) {
                        const createdVariants = await Promise.all(variants.map(variant => tx.test.create({ data: variant })));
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

                return await tx.test.findUnique({
                    where: { id: test.id },
                    include: {
                        createdBy: { select: { id: true, firstName: true, lastName: true } },
                        questions: { orderBy: { order: 'asc' } },
                        attempts: true
                    }
                });
            }, { timeout: 30000 });

            if (!result) throw new Error('Failed to create test');

            logger.info('Test with questions created successfully', { testId: result.id, title: result.title, questionCount: questionsData.length, createdById });
            return result;
        } catch (error: any) {
            logger.error('Failed to create test with questions', { testData: { title: testData.title, category: testData.category, level: testData.level, type: testData.type }, questionsDataCount: questionsData?.length, createdById, error: { message: error.message, code: error.code } });
            if (error.code === 'P2002') throw new ValidationError('A test with this title already exists');
            else if (error.code === 'P2003') throw new ValidationError('Invalid reference: The test or related data is invalid');
            else if (error.message?.includes('Invalid enum value')) throw new ValidationError(`Invalid enum value: ${error.message}. Please check category and level values.`);
            else if (error.message?.includes('required')) throw new ValidationError(`Missing required field: ${error.message}`);
            throw error;
        }
    }

    /**
     * Get test by ID
     */
    static async getTestById(testId: string, userId?: string): Promise<TestWithDetails> {
        try {
            const test = await prisma.test.findUnique({
                where: { id: testId },
                include: {
                    createdBy: { select: { id: true, firstName: true, lastName: true, role: true } },
                    questions: { orderBy: { order: 'asc' } },
                    attempts: userId ? { where: { userId }, orderBy: { createdAt: 'desc' } } : undefined
                }
            });

            if (!test) throw new NotFoundError('Test not found');

            if (test.requiredTier !== SubscriptionTier.FREE && userId) {
                const user = await prisma.user.findUnique({ where: { id: userId }, select: { subscriptionTier: true } });
                if (user && !this.hasAccessToTier(user.subscriptionTier, test.requiredTier)) {
                    throw new AuthorizationError('Subscription upgrade required to access this test');
                }
            }

            let bestScore = 0;
            let attemptsCount = 0;

            if (test.attempts && test.attempts.length > 0) {
                attemptsCount = test.attempts.length;
                const completedAttempts = test.attempts.filter(a => a.status === TestAttemptStatus.COMPLETED && a.score !== null);
                if (completedAttempts.length > 0) bestScore = Math.max(...completedAttempts.map(a => a.score!));
            }

            const questionIds = test.questions.map((q: any) => q.id);
            const uniqueIds = new Set(questionIds);
            if (questionIds.length !== uniqueIds.size) {
                const seenIds = new Set<string>();
                test.questions = test.questions.filter((q: any) => {
                    if (seenIds.has(q.id)) return false;
                    seenIds.add(q.id);
                    return true;
                });
            }

            const transformedQuestions = test.questions.map((q: any) => {
                const question: any = {
                    id: q.id,
                    text: q.questionText,
                    questionText: q.questionText,
                    questionTextEn: q.questionTextEn,
                    type: q.type,
                    allowPause: true,
                    allowRewind: true,
                    timeLimit: undefined,
                    points: q.points,
                    passage: q.passage || null,
                    fileUrl: q.fileUrl || null,
                    minWords: q.minWords || null,
                    maxWords: q.maxWords || null,
                    writingType: q.writingType || null,
                    section: (q as any).section || null
                };

                let options: any = q.options;
                if (typeof options === 'string') {
                    try { options = JSON.parse(options); } catch (e) { options = []; }
                }

                if (Array.isArray(options)) {
                    question.options = options;
                } else if (options && typeof options === 'object') {
                    if (options.choices && Array.isArray(options.choices)) question.options = options.choices;
                    else if (Array.isArray(options)) question.options = options;
                    else question.options = [];

                    if (options.audioUrl) question.audioUrl = options.audioUrl;
                    if (options.videoUrl) question.videoUrl = options.videoUrl;
                    if (options.imageUrl) question.imageUrl = options.imageUrl;
                    if (options.section) question.section = options.section;
                } else {
                    question.options = [];
                }

                return question;
            });

            const testWithDetails: TestWithDetails & { fileUrl?: string; category?: string } = {
                ...test,
                questions: transformedQuestions as any,
                fileUrl: (test as any).fileUrl || undefined,
                category: test.category,
                isFavorited: false,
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
    static async getAllTests(pagination: PaginationParams, filters: FilterParams, userId?: string) {
        try {
            const { page = 1, limit = 10, sortBy = 'createdAt', sortOrder = 'desc' } = pagination;
            const { search, level, category, tier, type } = filters;

            let userSubscriptionTier: SubscriptionTier | null = null;
            if (userId) {
                const user = await prisma.user.findUnique({ where: { id: userId }, select: { subscriptionTier: true } });
                userSubscriptionTier = user?.subscriptionTier || null;
            }

            const where: any = { status: TestStatus.PUBLISHED };

            if (userSubscriptionTier) {
                const tierHierarchy = { [SubscriptionTier.FREE]: 0, [SubscriptionTier.ESSENTIAL]: 1, [SubscriptionTier.PREMIUM]: 2, [SubscriptionTier.PRO]: 3 };
                const userTierLevel = tierHierarchy[userSubscriptionTier] || 0;
                const allowedTiers = Object.entries(tierHierarchy).filter(([_, level]) => level <= userTierLevel).map(([tier, _]) => tier as SubscriptionTier);
                where.requiredTier = { in: allowedTiers };
            } else {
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

            if (level) where.level = level;
            if (category) where.category = category;
            if (tier) {
                const requestedTier = tier.toUpperCase() as SubscriptionTier;
                if (userSubscriptionTier) {
                    const tierHierarchy = { [SubscriptionTier.FREE]: 0, [SubscriptionTier.ESSENTIAL]: 1, [SubscriptionTier.PREMIUM]: 2, [SubscriptionTier.PRO]: 3 };
                    const userTierLevel = tierHierarchy[userSubscriptionTier] || 0;
                    const requestedTierLevel = tierHierarchy[requestedTier] || 0;
                    if (requestedTierLevel <= userTierLevel) where.requiredTier = requestedTier;
                    else where.requiredTier = { in: [] };
                } else {
                    if (requestedTier === SubscriptionTier.FREE) where.requiredTier = SubscriptionTier.FREE;
                    else where.requiredTier = { in: [] };
                }
            }
            if (type) where.type = type;

            const [userRow, total] = await Promise.all([
                userId ? prisma.user.findUnique({ where: { id: userId }, select: { subscriptionTier: true } }) : Promise.resolve(null),
                prisma.test.count({ where })
            ]);
            userSubscriptionTier = userRow?.subscriptionTier || null;

            if (userId && userSubscriptionTier) {
                const tierHierarchy = { [SubscriptionTier.FREE]: 0, [SubscriptionTier.ESSENTIAL]: 1, [SubscriptionTier.PREMIUM]: 2, [SubscriptionTier.PRO]: 3 };
                const userTierLevel = tierHierarchy[userSubscriptionTier] || 0;
                const allowedTiers = Object.entries(tierHierarchy).filter(([_, level]) => level <= userTierLevel).map(([tier, _]) => tier as SubscriptionTier);
                where.requiredTier = { in: allowedTiers };
            }

            const tests = await prisma.test.findMany({
                where,
                include: {
                    createdBy: { select: { id: true, firstName: true, lastName: true, role: true } },
                    attempts: userId ? { where: { userId }, orderBy: { createdAt: 'desc' }, take: 10 } : { take: 0 }
                },
                orderBy: { [sortBy]: sortOrder },
                skip: (page - 1) * limit,
                take: limit
            });

            const testGroups = new Map<string, typeof tests>();
            for (const test of tests) {
                const normalizedTitle = test.title.trim().toLowerCase();
                if (!testGroups.has(normalizedTitle)) testGroups.set(normalizedTitle, []);
                testGroups.get(normalizedTitle)!.push(test);
            }

            const unifiedTests = Array.from(testGroups.entries()).map(([normalizedTitle, testGroup]) => {
                const primaryTest = testGroup.reduce((best, current) => {
                    if (current.createdAt > best.createdAt) return current;
                    if (current.questionCount > best.questionCount) return current;
                    return best;
                });

                const allLevelsSet = new Set<CourseLevel>();
                testGroup.forEach(t => {
                    if ((t as any).availableLevels && Array.isArray((t as any).availableLevels) && (t as any).availableLevels.length > 0) {
                        (t as any).availableLevels.forEach((level: CourseLevel) => allLevelsSet.add(level));
                    } else {
                        allLevelsSet.add(t.level);
                    }
                });
                const aggregatedLevels = Array.from(allLevelsSet);

                const allSubscriptionsSet = new Set<SubscriptionTier>();
                testGroup.forEach(t => {
                    if ((t as any).availableSubscriptions && Array.isArray((t as any).availableSubscriptions) && (t as any).availableSubscriptions.length > 0) {
                        (t as any).availableSubscriptions.forEach((tier: SubscriptionTier) => allSubscriptionsSet.add(tier));
                    } else {
                        allSubscriptionsSet.add(t.requiredTier);
                    }
                });
                const aggregatedSubscriptions = Array.from(allSubscriptionsSet);

                return {
                    ...primaryTest,
                    level: aggregatedLevels[0] || primaryTest.level,
                    requiredTier: aggregatedSubscriptions[0] || primaryTest.requiredTier,
                    availableLevels: aggregatedLevels,
                    availableSubscriptions: aggregatedSubscriptions,
                };
            });

            const testsWithDetails: TestWithDetails[] = unifiedTests.map(test => {
                let bestScore = 0;
                let attemptsCount = 0;
                if (test.attempts && test.attempts.length > 0) {
                    attemptsCount = test.attempts.length;
                    const completedAttempts = test.attempts.filter(a => a.status === TestAttemptStatus.COMPLETED && a.score !== null);
                    if (completedAttempts.length > 0) bestScore = Math.max(...completedAttempts.map(a => a.score!));
                }
                let fileUrl: string | undefined = undefined;
                const fileUrlTag = test.tags.find(tag => tag.startsWith('fileUrl:'));
                if (fileUrlTag) fileUrl = fileUrlTag.replace('fileUrl:', '');

                return {
                    ...test,
                    fileUrl: fileUrl,
                    isFavorited: false,
                    bestScore,
                    attemptsCount
                };
            });

            const deduplicatedTotal = unifiedTests.length;
            return {
                tests: testsWithDetails,
                pagination: { page, limit, total: deduplicatedTotal, totalPages: Math.ceil(deduplicatedTotal / limit) }
            };
        } catch (error) {
            logger.error('Failed to get all tests', { error });
            throw error;
        }
    }

    static async addQuestionsToTest(testId: string, questions: any[], userId: string) {
        try {
            const test = await prisma.test.findUnique({ where: { id: testId }, include: { createdBy: true } });
            if (!test) throw new NotFoundError('Test not found');
            if (test.createdById !== userId) throw new AuthorizationError('Access denied. You can only add questions to your own tests.');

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

    static async getTestQuestions(testId: string, userId: string) {
        try {
            const test = await prisma.test.findUnique({ where: { id: testId }, include: { createdBy: true } });
            if (!test) throw new NotFoundError('Test not found');
            if (test.createdById !== userId) throw new AuthorizationError('Access denied. You can only view questions for your own tests.');

            const questions = await prisma.testQuestion.findMany({ where: { testId }, orderBy: { order: 'asc' } });
            return questions;
        } catch (error) {
            logger.error('Error getting test questions', { error, testId, userId });
            throw error;
        }
    }

    static async updateTestQuestion(testId: string, questionId: string, questionData: any, userId: string) {
        try {
            const test = await prisma.test.findUnique({ where: { id: testId }, include: { createdBy: true } });
            if (!test) throw new NotFoundError('Test not found');
            if (test.createdById !== userId) throw new AuthorizationError('Access denied. You can only update questions for your own tests.');

            // Handle passage file upload to Cloudinary
            let passageFileUrl = questionData.fileUrl || null;
            if (questionData.passageFile && typeof questionData.passageFile === 'object') {
                try {
                    const uploadResult = await CloudinaryService.uploadBuffer(
                        Buffer.from(questionData.passageFile.buffer),
                        {
                            folder: 'test-passages',
                            resource_type: 'raw',
                            public_id: `passage-${test.id}-${questionId}`
                        }
                    );
                    passageFileUrl = uploadResult.secure_url;
                    logger.info('Passage file uploaded to Cloudinary during update', { questionId, url: passageFileUrl });
                } catch (error) {
                    logger.error('Failed to upload passage file to Cloudinary during update', { error, questionId });
                }
            }

            // Remove passageFile from data before updating (it's not a database field)
            const { passageFile, ...updateData } = questionData;
            updateData.fileUrl = passageFileUrl;

            const question = await prisma.testQuestion.update({ where: { id: questionId, testId }, data: updateData });
            return question;
        } catch (error) {
            logger.error('Error updating test question', { error, testId, questionId, userId });
            throw error;
        }
    }

    static async deleteTestQuestion(testId: string, questionId: string, userId: string) {
        try {
            const test = await prisma.test.findUnique({ where: { id: testId }, include: { createdBy: true } });
            if (!test) throw new NotFoundError('Test not found');
            if (test.createdById !== userId) throw new AuthorizationError('Access denied. You can only delete questions from your own tests.');

            await prisma.testQuestion.delete({ where: { id: questionId, testId } });
            return true;
        } catch (error) {
            logger.error('Error deleting test question', { error, testId, questionId, userId });
            throw error;
        }
    }

    private static hasAccessToTier(userTier: SubscriptionTier, requiredTier: SubscriptionTier): boolean {
        const tierHierarchy = { [SubscriptionTier.FREE]: 0, [SubscriptionTier.ESSENTIAL]: 1, [SubscriptionTier.PREMIUM]: 2, [SubscriptionTier.PRO]: 3 };
        return tierHierarchy[userTier] >= tierHierarchy[requiredTier];
    }

    static async deleteTest(testId: string, userId: string, userRole: UserRole): Promise<void> {
        try {
            if (![UserRole.ADMIN, UserRole.SENIOR_MANAGER, UserRole.JUNIOR_MANAGER].includes(userRole as any)) {
                throw new AuthorizationError('Access denied. Manager role required.');
            }

            const test = await prisma.test.findUnique({ where: { id: testId }, include: { questions: { select: { id: true, fileUrl: true } } } });
            if (!test) throw new NotFoundError('Test not found');

            if (userRole === UserRole.JUNIOR_MANAGER && test.createdById !== userId) {
                throw new AuthorizationError('You can only delete tests you created');
            }

            if (test.image) {
                try {
                    const imageUrl = test.image;
                    const publicIdMatch = imageUrl.match(/\/(?:v\d+\/)?([^\/]+)\.(jpg|jpeg|png|gif|webp)$/);
                    if (publicIdMatch) {
                        const publicId = publicIdMatch[1];
                        const cleanPublicId = publicId.replace(/^v\d+\//, '');
                        await CloudinaryService.deleteFile(cleanPublicId, 'image');
                        logger.info('Test image deleted from Cloudinary', { testId, publicId: cleanPublicId });
                    }
                } catch (cloudinaryError) {
                    logger.warn('Failed to delete test image from Cloudinary', { testId, image: test.image, error: cloudinaryError });
                }
            }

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
                        logger.warn('Failed to delete question file from Cloudinary', { testId, questionId: question.id, fileUrl: question.fileUrl, error: cloudinaryError });
                    }
                }
            }

            await prisma.test.delete({ where: { id: testId } });
            logger.info('Test deleted successfully', { testId, deletedBy: userId });
        } catch (error) {
            logger.error('Failed to delete test', { testId, userId, error });
            throw error;
        }
    }
}
