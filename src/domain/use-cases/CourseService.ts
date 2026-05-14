import { prisma } from '@infrastructure/prisma/connection';
import {
  NotFoundError,
  ValidationError,
  ConflictError,
  AuthorizationError
} from '@interfaces/http/middleware/errorHandler';
import {
  CourseWithDetails,
  CreateCourseRequest,
  UpdateCourseRequest,
  PaginationParams,
  FilterParams
} from '@shared/types';
import { UserRole, SubscriptionTier, CourseLevel, CourseCategory } from '@prisma/client';
import { logger } from '@shared/utils/logger';
import { CloudinaryService } from './CloudinaryService';

export class CourseService {
  /**
   * Create a new course (Manager/Admin only)
   */
  static async createCourse(
    courseData: CreateCourseRequest,
    createdById: string,
    creatorRole: UserRole
  ): Promise<CourseWithDetails> {
    try {
      // Check authorization
      if (![UserRole.ADMIN, UserRole.SENIOR_MANAGER, UserRole.JUNIOR_MANAGER].includes(creatorRole as any)) {
        throw new AuthorizationError('Access denied. Manager role required.');
      }

      // Create course
      const course = await prisma.course.create({
        data: {
          ...courseData,
          createdById,
          isPublished: false
        },
        include: {
          createdBy: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              role: true
            }
          },
          enrollments: true,
          lessons_data: true,
          _count: {
            select: {
              enrollments: true,
              lessons_data: true
            }
          }
        }
      });

      logger.info('Course created successfully', {
        courseId: course.id,
        title: course.title,
        createdById
      });

      return course as CourseWithDetails;
    } catch (error) {
      logger.error('Failed to create course', { courseData, createdById, error });
      throw error;
    }
  }

  /**
   * Get course by ID
   */
  static async getCourseById(
    courseId: string,
    userId?: string
  ): Promise<CourseWithDetails> {
    try {
      const course = await prisma.course.findUnique({
        where: { id: courseId },
        include: {
          createdBy: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              role: true
            }
          },
          enrollments: userId ? {
            where: { userId },
            include: {
              user: {
                select: {
                  id: true,
                  firstName: true,
                  lastName: true
                }
              }
            }
          } : {
            include: {
              user: {
                select: {
                  id: true,
                  firstName: true,
                  lastName: true
                }
              }
            }
          },
          lessons_data: {
            orderBy: { order: 'asc' }
          },
          progress: userId ? {
            where: { userId }
          } : undefined,
          _count: {
            select: {
              enrollments: true,
              lessons_data: true
            }
          }
        }
      });

      if (!course) {
        throw new NotFoundError('Course not found');
      }

      // Check if user has access to this course
      if (course.requiredTier !== SubscriptionTier.FREE && userId) {
        // Course creators have automatic access to their own courses
        if (course.createdById === userId) {
          // Creator has full access to their own course
        } else {
          // Check subscription tier for non-creators
          const user = await prisma.user.findUnique({
            where: { id: userId },
            select: { subscriptionTier: true }
          });

          if (user && !this.hasAccessToTier(user.subscriptionTier, course.requiredTier)) {
            throw new AuthorizationError('Subscription upgrade required to access this course');
          }
        }
      }

      // Add computed fields
      const courseWithDetails: CourseWithDetails = {
        ...course,
        userProgress: course.progress?.[0],
        isFavorited: false, // Will be calculated separately if needed
        isEnrolled: userId ? (
          course.enrollments.some(e => e.userId === userId) ||
          course.createdById === userId // Course creators are automatically enrolled
        ) : false,
        progress: course.progress?.[0] ? {
          completedLessons: 0, // This would need to be calculated based on actual progress
          totalLessons: course._count.lessons_data,
          percentage: course.progress[0].progressPercentage
        } : undefined
      } as CourseWithDetails;

      return courseWithDetails;
    } catch (error) {
      logger.error('Failed to get course by ID', { courseId, userId, error });
      throw error;
    }
  }

  /**
   * Get all courses with pagination and filtering
   */
  static async getAllCourses(
    pagination: PaginationParams,
    filters: FilterParams,
    userId?: string,
    userRole?: UserRole
  ): Promise<{
    courses: CourseWithDetails[];
    pagination: {
      page: number;
      limit: number;
      total: number;
      totalPages: number;
    };
  }> {
    try {
      const { page = 1, limit = 10, sortBy = 'createdAt', sortOrder = 'desc' } = pagination;
      const { search, level, category, tier } = filters;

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
      const where: any = {};

      // Only show published courses to regular users, but admins can see all
      if (!userRole || ![UserRole.ADMIN, UserRole.SENIOR_MANAGER, UserRole.JUNIOR_MANAGER].includes(userRole as any)) {
        where.isPublished = true;
      }

      // Filter by subscription tier access - only show courses user can access
      // Admins and managers can see all courses regardless of subscription
      if (!userRole || ![UserRole.ADMIN, UserRole.SENIOR_MANAGER, UserRole.JUNIOR_MANAGER].includes(userRole as any)) {
        if (userSubscriptionTier) {
          // User is authenticated - filter by their subscription tier
          const tierHierarchy = {
            [SubscriptionTier.FREE]: 0,
            [SubscriptionTier.ESSENTIAL]: 1,
            [SubscriptionTier.PREMIUM]: 2,
            [SubscriptionTier.PRO]: 3
          };
          const userTierLevel = tierHierarchy[userSubscriptionTier] || 0;

          // Only show courses where requiredTier level <= user tier level
          const allowedTiers = Object.entries(tierHierarchy)
            .filter(([_, level]) => level <= userTierLevel)
            .map(([tier, _]) => tier as SubscriptionTier);

          where.requiredTier = { in: allowedTiers };
        } else {
          // User is not authenticated - only show FREE courses
          where.requiredTier = SubscriptionTier.FREE;
        }
      }

      if (search) {
        where.OR = [
          { title: { contains: search, mode: 'insensitive' } },
          { titleEn: { contains: search, mode: 'insensitive' } },
          { description: { contains: search, mode: 'insensitive' } },
          { tags: { has: search } },
          { createdBy: { firstName: { contains: search, mode: 'insensitive' } } },
          { createdBy: { lastName: { contains: search, mode: 'insensitive' } } },
          // Also allow searching by level code (e.g. "A1")
          { level: { equals: search.toUpperCase() as any } }
        ];
      }

      if (level) {
        // Handle multiple levels if passed as comma-separated string
        const levels = level.includes(',') ? level.split(',') : [level];

        where.AND = where.AND || [];
        where.AND.push({
          OR: levels.map(lvl => ({
            OR: [
              { level: lvl as any },
              { availableLevels: { array_contains: lvl } }
            ]
          }))
        });
      }

      if (category) {
        where.category = category;
      }

      if (tier) {
        // If tier filter is specified, it should still respect user access
        // But allow filtering within accessible tiers
        const requestedTier = tier.toUpperCase() as SubscriptionTier;
        where.AND = where.AND || [];

        if (!userRole || ![UserRole.ADMIN, UserRole.SENIOR_MANAGER, UserRole.JUNIOR_MANAGER].includes(userRole as any)) {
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
              where.AND.push({
                OR: [
                  { requiredTier: requestedTier },
                  { availableSubscriptions: { array_contains: requestedTier } }
                ]
              });
            } else {
              // User doesn't have access to requested tier, return empty
              where.AND.push({ requiredTier: { in: [] } });
            }
          } else {
            // Not authenticated - only allow FREE tier filter
            if (requestedTier === SubscriptionTier.FREE) {
              where.AND.push({
                OR: [
                  { requiredTier: SubscriptionTier.FREE },
                  { availableSubscriptions: { array_contains: SubscriptionTier.FREE } }
                ]
              });
            } else {
              where.AND.push({ requiredTier: { in: [] } });
            }
          }
        } else {
          // Admins/managers can filter by any tier
          where.AND.push({
            OR: [
              { requiredTier: requestedTier },
              { availableSubscriptions: { array_contains: requestedTier } }
            ]
          });
        }
      }

      // Get courses with a reasonable fetch cap to prevent unbounded memory usage.
      // Deduplication and in-memory pagination happen below, so we fetch a window
      // larger than one page but capped to avoid OOM on large tables.
      const fetchLimit = Math.min(limit * 20, 500);
      const allCourses = await prisma.course.findMany({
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
          enrollments: userId ? {
            where: { userId }
          } : {
            take: 0
          },
          progress: userId ? {
            where: { userId }
          } : undefined,
          lessons_data: {
            orderBy: { order: 'asc' },
            select: {
              id: true,
              title: true,
              content: true,
              videoUrl: true,
              duration: true,
              order: true,
              resources: true
            }
          },
          _count: {
            select: {
              enrollments: true,
              lessons_data: true
            }
          }
        },
        orderBy: { [sortBy]: sortOrder },
        take: fetchLimit
      });

      // Process all courses (don't filter out - show all with access flags)
      // Deduplicate by title and check subscription access
      const courseMap = new Map<string, any>();

      for (const course of allCourses) {
        // Parse availableSubscriptions from JSON field
        let availableSubs: SubscriptionTier[] = [];
        const subsField = (course as any).availableSubscriptions;

        // Handle null, undefined, or empty values
        if (subsField != null && subsField !== 'null' && subsField !== '') {
          try {
            // Handle JSON field - could be string, array, or already parsed
            if (typeof subsField === 'string') {
              // Check if it's a JSON string
              if (subsField.trim().startsWith('[') || subsField.trim().startsWith('{')) {
                availableSubs = JSON.parse(subsField);
              } else {
                // Single value as string
                availableSubs = [subsField as SubscriptionTier];
              }
            } else if (Array.isArray(subsField)) {
              availableSubs = subsField;
            } else if (typeof subsField === 'object') {
              // Handle Prisma JsonNull or other object types
              availableSubs = [];
            }
          } catch (e) {
            // If parsing fails, fall back to requiredTier
            availableSubs = [];
          }
        }

        // If no availableSubscriptions, use requiredTier (this handles null/undefined cases)
        if (availableSubs.length === 0) {
          availableSubs = [course.requiredTier];
        }

        // IMPORTANT: If course is FREE (requiredTier = FREE or FREE is in availableSubscriptions), everyone has access
        const isFreeCourse = course.requiredTier === SubscriptionTier.FREE || availableSubs.includes(SubscriptionTier.FREE);

        let hasAccess = false;
        let requiredTierForAccess: SubscriptionTier = course.requiredTier;

        if (isFreeCourse) {
          // FREE courses are accessible to everyone - no restrictions
          hasAccess = true;
          requiredTierForAccess = SubscriptionTier.FREE;
          logger.debug('FREE course - granting access', { courseId: course.id, title: course.title });
        } else {
          // For paid courses, check access using hierarchy: user can access if their tier >= any required tier
          // PRO can access all, PREMIUM can access PREMIUM/ESSENTIAL, etc.
          const effectiveUserTier = userSubscriptionTier || SubscriptionTier.FREE;
          logger.debug('Checking paid course access', {
            courseId: course.id,
            title: course.title,
            userSubscriptionTier: effectiveUserTier,
            availableSubs,
            requiredTier: course.requiredTier
          });

          for (const tier of availableSubs) {
            const canAccess = this.hasAccessToTier(effectiveUserTier, tier);
            logger.debug('Access check', {
              userTier: effectiveUserTier,
              courseTier: tier,
              canAccess,
              courseTitle: course.title
            });

            if (canAccess) {
              hasAccess = true;
              requiredTierForAccess = tier;
              break;
            }
          }

          // If user doesn't have access to any tier, find the minimum required tier
          if (!hasAccess) {
            // Find the lowest tier in availableSubs that user needs
            const tierHierarchy = {
              [SubscriptionTier.FREE]: 0,
              [SubscriptionTier.ESSENTIAL]: 1,
              [SubscriptionTier.PREMIUM]: 2,
              [SubscriptionTier.PRO]: 3
            };

            const userTierLevel = tierHierarchy[effectiveUserTier];
            const requiredTiers = availableSubs.map(t => ({
              tier: t,
              level: tierHierarchy[t]
            })).filter(t => t.level > userTierLevel);

            if (requiredTiers.length > 0) {
              requiredTierForAccess = requiredTiers.sort((a, b) => a.level - b.level)[0].tier;
            } else {
              requiredTierForAccess = availableSubs[0] || course.requiredTier;
            }
          }
        }

        // Add access information to course
        (course as any).hasAccess = hasAccess;
        (course as any).requiredTierForAccess = requiredTierForAccess;

        // Deduplicate by title - normalize title (trim, lowercase) to catch all duplicates
        const normalizedTitle = course.title.trim().toLowerCase();

        // Keep only the first course with this title (prefer one with more lessons or more recent)
        if (!courseMap.has(normalizedTitle)) {
          courseMap.set(normalizedTitle, course);
        } else {
          // If duplicate found, keep the one with more lessons or more recent
          const existing = courseMap.get(normalizedTitle);
          const existingLessons = existing?.lessons_data?.length || 0;
          const currentLessons = course.lessons_data?.length || 0;

          // Prefer course with more lessons, or if equal, keep the more recent one
          if (currentLessons > existingLessons ||
            (currentLessons === existingLessons && course.createdAt > existing.createdAt)) {
            courseMap.set(normalizedTitle, course);
          }
        }
      }

      const uniqueCourses = Array.from(courseMap.values());

      // Apply pagination after deduplication
      const total = uniqueCourses.length;
      const totalPages = Math.ceil(total / limit);
      const paginatedCourses = uniqueCourses.slice((page - 1) * limit, page * limit);

      // Add computed fields
      const coursesWithDetails: CourseWithDetails[] = paginatedCourses.map(course => {
        // ALWAYS calculate real duration from lesson durations - NEVER use stored course.duration
        // Sum all lesson durations to get actual course duration
        const realDuration = course.lessons_data && course.lessons_data.length > 0
          ? course.lessons_data.reduce((total, lesson) => {
            const lessonDuration = lesson.duration || 0
            return total + lessonDuration
          }, 0)
          : 0; // If no lessons, duration is 0

        // Parse availableLevels from JSON if needed
        let availableLevels: CourseLevel[] = [];
        if ((course as any).availableLevels) {
          try {
            const levels = (course as any).availableLevels;
            if (typeof levels === 'string') {
              availableLevels = JSON.parse(levels);
            } else if (Array.isArray(levels)) {
              availableLevels = levels;
            }
          } catch (e) {
            availableLevels = [course.level];
          }
        }
        if (availableLevels.length === 0) {
          availableLevels = [course.level];
        }

        // Parse availableSubscriptions from JSON if needed
        let availableSubscriptions: SubscriptionTier[] = [];
        if ((course as any).availableSubscriptions) {
          try {
            const subs = (course as any).availableSubscriptions;
            if (typeof subs === 'string') {
              availableSubscriptions = JSON.parse(subs);
            } else if (Array.isArray(subs)) {
              availableSubscriptions = subs;
            }
          } catch (e) {
            availableSubscriptions = [course.requiredTier];
          }
        }
        if (availableSubscriptions.length === 0) {
          availableSubscriptions = [course.requiredTier];
        }

        return {
          ...course,
          duration: realDuration, // Use calculated duration in minutes (from lessons_data only)
          lessons_data: course.lessons_data, // Explicitly include lessons_data
          availableLevels: availableLevels, // Include availableLevels for filtering
          availableSubscriptions: availableSubscriptions, // Include availableSubscriptions
          thumbnail: course.thumbnail, // Include thumbnail for video thumbnails
          userProgress: course.progress?.[0],
          isFavorited: false, // Will be calculated separately if needed
          isEnrolled: course.enrollments.length > 0,
          hasAccess: (course as any).hasAccess ?? true, // Access flag for frontend
          requiredTierForAccess: (course as any).requiredTierForAccess ?? course.requiredTier, // Minimum tier needed
          progress: course.progress?.[0] ? {
            completedLessons: 0, // This would need to be calculated based on actual progress
            totalLessons: course._count.lessons_data,
            percentage: course.progress[0].progressPercentage
          } : undefined
        } as CourseWithDetails;
      });

      return {
        courses: coursesWithDetails,
        pagination: {
          page,
          limit,
          total,
          totalPages
        }
      };
    } catch (error) {
      logger.error('Failed to get all courses', { error });
      throw error;
    }
  }

  /**
   * Update course (Creator/Admin only)
   */
  static async updateCourse(
    courseId: string,
    updateData: UpdateCourseRequest,
    userId: string,
    userRole: UserRole
  ): Promise<CourseWithDetails> {
    try {
      // Get existing course
      const existingCourse = await prisma.course.findUnique({
        where: { id: courseId }
      });

      if (!existingCourse) {
        throw new NotFoundError('Course not found');
      }

      // Check authorization
      if (userRole !== UserRole.ADMIN && existingCourse.createdById !== userId) {
        throw new AuthorizationError('Access denied. You can only edit your own courses.');
      }

      // Update course
      const updatedCourse = await prisma.course.update({
        where: { id: courseId },
        data: {
          ...updateData,
          updatedAt: new Date()
        },
        include: {
          createdBy: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              role: true
            }
          },
          enrollments: true,
          lessons_data: {
            orderBy: { order: 'asc' }
          },
          _count: {
            select: {
              enrollments: true,
              lessons_data: true
            }
          }
        }
      });

      logger.info('Course updated successfully', {
        courseId,
        title: updatedCourse.title,
        updatedBy: userId
      });

      return updatedCourse as CourseWithDetails;
    } catch (error) {
      logger.error('Failed to update course', { courseId, updateData, userId, error });
      throw error;
    }
  }

  /**
   * Delete course (Creator/Admin only)
   * Deletes course from database and associated files from Cloudinary
   */
  static async deleteCourse(
    courseId: string,
    userId: string,
    userRole: UserRole
  ): Promise<void> {
    try {
      // Get existing course with lessons to find all file URLs
      const existingCourse = await prisma.course.findUnique({
        where: { id: courseId },
        include: {
          lessons_data: {
            select: {
              id: true,
              videoUrl: true,
              content: true
            }
          }
        }
      });

      if (!existingCourse) {
        throw new NotFoundError('Course not found');
      }

      // Check authorization
      if (userRole !== UserRole.ADMIN && existingCourse.createdById !== userId) {
        throw new AuthorizationError('Access denied. You can only delete your own courses.');
      }

      // Delete course thumbnail from Cloudinary if exists
      if (existingCourse.thumbnail) {
        try {
          const thumbnailUrl = existingCourse.thumbnail;
          const publicIdMatch = thumbnailUrl.match(/\/(?:v\d+\/)?([^\/]+)\.(jpg|jpeg|png|gif|webp)$/);

          if (publicIdMatch) {
            const publicId = publicIdMatch[1];
            const cleanPublicId = publicId.replace(/^v\d+\//, '');
            await CloudinaryService.deleteFile(cleanPublicId, 'image');
            logger.info('Course thumbnail deleted from Cloudinary', { courseId, publicId: cleanPublicId });
          }
        } catch (cloudinaryError) {
          logger.warn('Failed to delete course thumbnail from Cloudinary', {
            courseId,
            thumbnail: existingCourse.thumbnail,
            error: cloudinaryError
          });
        }
      }

      // Delete lesson files/videos from Cloudinary
      for (const lesson of existingCourse.lessons_data) {
        // Delete video if exists
        if (lesson.videoUrl) {
          try {
            const videoUrl = lesson.videoUrl as string;
            const publicIdMatch = videoUrl.match(/\/(?:v\d+\/)?([^\/]+)\.(mp4|webm|mov)$/);

            if (publicIdMatch) {
              const publicId = publicIdMatch[1];
              const cleanPublicId = publicId.replace(/^v\d+\//, '');
              await CloudinaryService.deleteFile(cleanPublicId, 'video');
              logger.info('Lesson video deleted from Cloudinary', { courseId, lessonId: lesson.id, publicId: cleanPublicId });
            }
          } catch (cloudinaryError) {
            logger.warn('Failed to delete lesson video from Cloudinary', {
              courseId,
              lessonId: lesson.id,
              videoUrl: lesson.videoUrl,
              error: cloudinaryError
            });
          }
        }

        // Delete content file if exists (PDF, etc.)
        if (lesson.content) {
          try {
            const contentUrl = lesson.content as string;
            const publicIdMatch = contentUrl.match(/\/(?:v\d+\/)?([^\/]+)\.(pdf|doc|docx)$/);

            if (publicIdMatch) {
              const publicId = publicIdMatch[1];
              const cleanPublicId = publicId.replace(/^v\d+\//, '');
              await CloudinaryService.deleteFile(cleanPublicId, 'raw');
              logger.info('Lesson content file deleted from Cloudinary', { courseId, lessonId: lesson.id, publicId: cleanPublicId });
            }
          } catch (cloudinaryError) {
            logger.warn('Failed to delete lesson content file from Cloudinary', {
              courseId,
              lessonId: lesson.id,
              content: lesson.content,
              error: cloudinaryError
            });
          }
        }
      }

      // Delete course from database (cascade will handle related records)
      await prisma.course.delete({
        where: { id: courseId }
      });

      logger.info('Course deleted successfully', { courseId, deletedBy: userId });
    } catch (error) {
      logger.error('Failed to delete course', { courseId, userId, error });
      throw error;
    }
  }

  /**
   * Enroll user in course
   */
  static async enrollInCourse(courseId: string, userId: string): Promise<void> {
    try {
      // Check if course exists
      const course = await prisma.course.findUnique({
        where: { id: courseId }
      });

      if (!course) {
        throw new NotFoundError('Course not found');
      }

      if (!course.isPublished) {
        throw new ValidationError('Course is not published');
      }

      // Course creators don't need to enroll in their own courses
      if (course.createdById === userId) {
        throw new ValidationError('Course creators have automatic access to their own courses');
      }

      // Check user subscription tier for non-creators
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { subscriptionTier: true }
      });

      if (!user) {
        throw new NotFoundError('User not found');
      }

      if (!this.hasAccessToTier(user.subscriptionTier, course.requiredTier)) {
        throw new AuthorizationError('Subscription upgrade required to enroll in this course');
      }

      // Check if already enrolled
      const existingEnrollment = await prisma.courseEnrollment.findUnique({
        where: {
          userId_courseId: {
            userId,
            courseId
          }
        }
      });

      if (existingEnrollment) {
        throw new ConflictError('Already enrolled in this course');
      }

      // Create enrollment
      await prisma.courseEnrollment.create({
        data: {
          userId,
          courseId,
          enrolledAt: new Date()
        }
      });

      // Update course enrolled count
      await prisma.course.update({
        where: { id: courseId },
        data: {
          enrolledCount: {
            increment: 1
          }
        }
      });

      logger.info('User enrolled in course successfully', { courseId, userId });
    } catch (error) {
      logger.error('Failed to enroll in course', { courseId, userId, error });
      throw error;
    }
  }

  /**
   * Unenroll user from course
   */
  static async unenrollFromCourse(courseId: string, userId: string): Promise<void> {
    try {
      // Check if enrollment exists
      const enrollment = await prisma.courseEnrollment.findUnique({
        where: {
          userId_courseId: {
            userId,
            courseId
          }
        }
      });

      if (!enrollment) {
        throw new NotFoundError('Not enrolled in this course');
      }

      // Delete enrollment
      await prisma.courseEnrollment.delete({
        where: {
          userId_courseId: {
            userId,
            courseId
          }
        }
      });

      // Update course enrolled count
      await prisma.course.update({
        where: { id: courseId },
        data: {
          enrolledCount: {
            decrement: 1
          }
        }
      });

      logger.info('User unenrolled from course successfully', { courseId, userId });
    } catch (error) {
      logger.error('Failed to unenroll from course', { courseId, userId, error });
      throw error;
    }
  }

  /**
   * Get user's enrolled courses
   */
  static async getUserEnrolledCourses(
    userId: string,
    pagination: PaginationParams
  ): Promise<{
    courses: CourseWithDetails[];
    pagination: {
      page: number;
      limit: number;
      total: number;
      totalPages: number;
    };
  }> {
    try {
      const { page = 1, limit = 10, sortBy = 'enrolledAt', sortOrder = 'desc' } = pagination;

      // Get total count
      const total = await prisma.courseEnrollment.count({
        where: { userId }
      });

      // Get enrolled courses
      const enrollments = await prisma.courseEnrollment.findMany({
        where: { userId },
        include: {
          course: {
            include: {
              createdBy: {
                select: {
                  id: true,
                  firstName: true,
                  lastName: true,
                  role: true
                }
              },
              progress: {
                where: { userId }
              },
              _count: {
                select: {
                  enrollments: true,
                  lessons_data: true
                }
              }
            }
          }
        },
        orderBy: { [sortBy]: sortOrder },
        skip: (page - 1) * limit,
        take: limit
      });

      const totalPages = Math.ceil(total / limit);

      // Transform to CourseWithDetails
      // Compute per-course completedLessons using `user_progress` (LESSON) so the Home snapshot is accurate.
      const courseIds = enrollments.map(e => e.courseId)
      const lessonsByCourse = await prisma.courseLesson.findMany({
        where: { courseId: { in: courseIds } },
        select: { id: true, courseId: true }
      })
      const lessonIds = lessonsByCourse.map(l => l.id)
      const lessonProgressRows = lessonIds.length
        ? await prisma.userProgress.findMany({
          where: { userId, contentType: 'LESSON', contentId: { in: lessonIds } },
          select: { contentId: true, progressPercentage: true, completedAt: true }
        })
        : []

      const progressByLessonId = new Map(lessonProgressRows.map(p => [p.contentId, p]))
      const lessonIdsByCourseId = new Map<string, string[]>()
      for (const l of lessonsByCourse) {
        const arr = lessonIdsByCourseId.get(l.courseId) || []
        arr.push(l.id)
        lessonIdsByCourseId.set(l.courseId, arr)
      }

      const courses: CourseWithDetails[] = enrollments.map(enrollment => {
        // Use COURSE UserProgress if exists, otherwise fallback to CourseEnrollment.progress,
        // otherwise derive from LESSON progress averages.
        const userProgress = enrollment.course.progress[0]
        const enrollmentProgress = enrollment.progress || 0

        const lessonIdsForCourse = lessonIdsByCourseId.get(enrollment.courseId) || []
        let completedLessons = 0
        let lessonProgressSum = 0
        for (const lessonId of lessonIdsForCourse) {
          const lp = progressByLessonId.get(lessonId)
          const pct = lp?.progressPercentage ?? 0
          lessonProgressSum += pct
          if (lp?.completedAt != null || pct >= 100) completedLessons++
        }
        const derivedPct = lessonIdsForCourse.length > 0 ? Math.round(lessonProgressSum / lessonIdsForCourse.length) : 0

        const progressPercentage = userProgress
          ? userProgress.progressPercentage
          : (enrollmentProgress > 0 ? enrollmentProgress : derivedPct)

        return {
          ...enrollment.course,
          userProgress: userProgress,
          isFavorited: false, // Will be calculated separately if needed
          isEnrolled: true,
          enrollmentStatus: enrollment.status, // Include enrollment status
          enrollmentProgress: enrollmentProgress, // Include enrollment progress
          progress: {
            completedLessons,
            totalLessons: enrollment.course._count.lessons_data,
            percentage: progressPercentage
          }
        } as CourseWithDetails
      })

      return {
        courses,
        pagination: {
          page,
          limit,
          total,
          totalPages
        }
      };
    } catch (error) {
      logger.error('Failed to get user enrolled courses', { userId, error });
      throw error;
    }
  }

  /**
   * Get course statistics for a user
   */
  static async getCourseStatistics(userId: string, userRole: UserRole): Promise<{
    totalCourses: number;
    publishedCourses: number;
    totalEnrollments: number;
    averageRating: number;
  }> {
    try {
      const whereClause: any = { createdById: userId };

      // Get basic statistics
      const [
        totalCourses,
        publishedCourses,
        totalEnrollments,
        averageRating
      ] = await Promise.all([
        // Total courses created by user
        prisma.course.count({ where: whereClause }),

        // Published courses
        prisma.course.count({
          where: { ...whereClause, isPublished: true }
        }),

        // Total enrollments across all user's courses
        prisma.courseEnrollment.count({
          where: {
            course: whereClause
          }
        }),

        // Average rating (placeholder - would need rating system)
        Promise.resolve(4.5) // Mock average rating
      ]);

      return {
        totalCourses,
        publishedCourses,
        totalEnrollments,
        averageRating
      };
    } catch (error) {
      logger.error('Failed to get course statistics', { userId, error });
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
   * Get curated collections for the Explore page
   */
  static async getExploreData(userId?: string): Promise<{
    trending: CourseWithDetails[];
    newest: CourseWithDetails[];
    recommended: CourseWithDetails[];
  }> {
    try {
      // 1. Newest Courses (most recently published)
      const newestCoursesRaw = await prisma.course.findMany({
        where: { isPublished: true },
        take: 6,
        orderBy: { createdAt: 'desc' },
        include: {
          createdBy: { select: { id: true, firstName: true, lastName: true } },
          _count: { select: { enrollments: true, lessons_data: true } }
        }
      });

      // 2. Trending Courses (most enrolled)
      const trendingCoursesRaw = await prisma.course.findMany({
        where: { isPublished: true },
        take: 6,
        orderBy: { enrolledCount: 'desc' },
        include: {
          createdBy: { select: { id: true, firstName: true, lastName: true } },
          _count: { select: { enrollments: true, lessons_data: true } }
        }
      });

      // 3. Recommended Courses (logic: based on user level or popular overall)
      let userLevel = 'A1';
      if (userId) {
        const user = await prisma.user.findUnique({
          where: { id: userId },
          select: { currentLevel: true }
        });
        userLevel = user?.currentLevel || 'A1';
      }

      const recommendedCoursesRaw = await prisma.course.findMany({
        where: { isPublished: true, level: userLevel as CourseLevel },
        take: 6,
        orderBy: { rating: 'desc' },
        include: {
          createdBy: { select: { id: true, firstName: true, lastName: true } },
          _count: { select: { enrollments: true, lessons_data: true } }
        }
      });

      // Transform raw courses to CourseWithDetails format
      const transform = (c: any) => ({
        ...c,
        isEnrolled: false,
        hasAccess: true, // Simplified for explore view
        progress: undefined
      } as CourseWithDetails);

      return {
        newest: newestCoursesRaw.map(transform),
        trending: trendingCoursesRaw.map(transform),
        recommended: recommendedCoursesRaw.map(transform)
      };
    } catch (error) {
      logger.error('Failed to get explore data', { error });
      throw error;
    }
  }
}
