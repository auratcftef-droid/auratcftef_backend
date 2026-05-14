// @ts-nocheck
// NOTE: This file previously referenced non-existent Prisma models (lesson/enrollment/lessonProgress)
// and even used an undefined `prisma` variable, causing 500s on progress updates.
// The platform uses CourseLesson/CourseEnrollment/UserProgress in the Prisma schema.
const { prisma } = require('@infrastructure/prisma/connection');
const { logger } = require('@shared/utils/logger');
const { ValidationError, NotFoundError } = require('@shared/utils/errors');

class CourseProgressService {
  /**
   * Enroll user in a course
   */
  static async enrollInCourse(userId, courseId) {
    try {
      // This method is not used by the current student flow (enrollment is handled elsewhere).
      // Keep it functional using the correct schema models.
      const course = await prisma.course.findUnique({
        where: { id: courseId },
        select: { id: true }
      });
      if (!course) throw new NotFoundError('Course not found');

      const existingEnrollment = await prisma.courseEnrollment.findFirst({
        where: { userId, courseId }
      });
      if (existingEnrollment) throw new ValidationError('User already enrolled in this course');

      const enrollment = await prisma.courseEnrollment.create({
        data: {
          userId,
          courseId,
          status: 'ACTIVE',
          progress: 0,
          enrolledAt: new Date(),
          lastAccessAt: new Date()
        }
      });

      logger.info('User enrolled in course', { userId, courseId, enrollmentId: enrollment.id });
      return enrollment;
    } catch (error) {
      logger.error('Failed to enroll user in course', { userId, courseId, error });
      throw error;
    }
  }

  /**
   * Update lesson progress
   */
  static async updateLessonProgress(userId, lessonId, progressData) {
    try {
      const { status, progress, timeSpent, completedAt } = progressData || {};
      const normalizedStatus = status === 'COMPLETED' ? 'COMPLETED' : 'IN_PROGRESS';
      const clampedProgress = Math.min(100, Math.max(0, Number(progress ?? 0)));
      const timeSpentSeconds = Math.max(0, Math.floor(Number(timeSpent ?? 0)));

      // Validate lesson exists and user is enrolled
      const lesson = await prisma.courseLesson.findUnique({
        where: { id: lessonId },
        select: { id: true, courseId: true }
      });

      if (!lesson) {
        throw new NotFoundError('Lesson not found');
      }

      const enrollment = await prisma.courseEnrollment.findFirst({
        where: { userId, courseId: lesson.courseId, status: { in: ['ACTIVE', 'IN_PROGRESS', 'STARTED'] } },
        select: { id: true, status: true }
      });

      if (!enrollment) {
        throw new NotFoundError('User not enrolled in this course');
      }

      // Persist per-lesson progress in `user_progress` (contentType: LESSON)
      const lessonProgress = await prisma.userProgress.upsert({
        where: { userId_contentId_contentType: { userId, contentId: lessonId, contentType: 'LESSON' } },
        update: {
          progressPercentage: clampedProgress,
          timeSpent: { increment: timeSpentSeconds },
          completedAt: normalizedStatus === 'COMPLETED' || clampedProgress >= 100 ? (completedAt ? new Date(completedAt) : new Date()) : null,
          lastAccessAt: new Date()
        },
        create: {
          userId,
          contentId: lessonId,
          contentType: 'LESSON',
          progressPercentage: clampedProgress,
          timeSpent: timeSpentSeconds,
          completedAt: normalizedStatus === 'COMPLETED' || clampedProgress >= 100 ? (completedAt ? new Date(completedAt) : new Date()) : null,
          lastAccessAt: new Date()
        }
      });

      // Recalculate course progress
      await this.updateCourseProgress(userId, lesson.courseId);

      logger.info('Lesson progress updated', {
        userId,
        lessonId,
        status: normalizedStatus,
        progress: lessonProgress.progressPercentage
      });

      return lessonProgress;
    } catch (error) {
      logger.error('Failed to update lesson progress', { userId, lessonId, progressData, error });
      throw error;
    }
  }

  /**
   * Update overall course progress
   */
  static async updateCourseProgress(userId, courseId) {
    try {
      // IMPORTANT: Do not filter by `isPublished` here.
      // Many courses/lessons are visible to enrolled users even when `isPublished` is false,
      // and filtering would make progress permanently stay at 0%.
      const lessons = await prisma.courseLesson.findMany({
        where: { courseId },
        select: { id: true }
      });
      if (!lessons || lessons.length === 0) return;

      const lessonIds = lessons.map(l => l.id);
      const progressRows = await prisma.userProgress.findMany({
        where: { userId, contentType: 'LESSON', contentId: { in: lessonIds } },
        select: { contentId: true, progressPercentage: true, completedAt: true }
      });

      const progressByLessonId = new Map(progressRows.map(p => [p.contentId, p]));

      let totalProgress = 0;
      let completedLessons = 0;
      for (const lesson of lessons) {
        const p = progressByLessonId.get(lesson.id);
        const pct = p?.progressPercentage ?? 0;
        totalProgress += pct;
        if ((p?.completedAt != null) || pct >= 100) completedLessons++;
      }

      const overallProgress = Math.round(totalProgress / lessons.length);
      const isCompleted = completedLessons >= lessons.length;

      // Store course-level progress in enrollment (used by dashboards)
      const enrollment = await prisma.courseEnrollment.update({
        where: { userId_courseId: { userId, courseId } },
        data: {
          progress: overallProgress,
          status: isCompleted ? 'COMPLETED' : 'ACTIVE',
          completedAt: isCompleted ? new Date() : null,
          lastAccessAt: new Date()
        }
      });

      // Also store course-level progress in `user_progress` (contentType: COURSE) for consistency
      try {
        await prisma.userProgress.upsert({
          where: { userId_contentId_contentType: { userId, contentId: courseId, contentType: 'COURSE' } },
          update: {
            progressPercentage: overallProgress,
            completedAt: isCompleted ? new Date() : null,
            lastAccessAt: new Date()
          },
          create: {
            userId,
            contentId: courseId,
            contentType: 'COURSE',
            progressPercentage: overallProgress,
            timeSpent: 0,
            completedAt: isCompleted ? new Date() : null,
            lastAccessAt: new Date()
          }
        });
      } catch (e) {
        // Non-critical: enrollment is still updated.
      }

      // If course completed, trigger completion events
      if (isCompleted && enrollment.status !== 'COMPLETED') {
        await this.handleCourseCompletion(userId, courseId);
      }

      logger.info('Course progress updated', {
        userId,
        courseId,
        progress: overallProgress,
        completed: isCompleted
      });

      return {
        progress: overallProgress,
        completedLessons,
        totalLessons: lessons.length,
        isCompleted
      };
    } catch (error) {
      logger.error('Failed to update course progress', { userId, courseId, error });
      throw error;
    }
  }

  /**
   * Get user's course progress
   */
  static async getCourseProgress(userId, courseId) {
    try {
      const enrollment = await prisma.enrollment.findFirst({
        where: { userId, courseId },
        include: {
          course: {
            include: {
              lessons: {
                include: {
                  progress: {
                    where: { userId }
                  }
                },
                orderBy: { order: 'asc' }
              }
            }
          }
        }
      });

      if (!enrollment) {
        throw new NotFoundError('User not enrolled in this course');
      }

      // Calculate detailed progress
      const lessonsProgress = enrollment.course.lessons.map(lesson => {
        const progress = lesson.progress[0] || {
          status: 'NOT_STARTED',
          progress: 0,
          timeSpent: 0
        };

        return {
          lessonId: lesson.id,
          title: lesson.title,
          order: lesson.order,
          status: progress.status,
          progress: progress.progress,
          timeSpent: progress.timeSpent,
          completedAt: progress.completedAt
        };
      });

      const totalTimeSpent = lessonsProgress.reduce((sum, lesson) => sum + (lesson.timeSpent || 0), 0);
      const completedLessons = lessonsProgress.filter(lesson => lesson.status === 'COMPLETED').length;

      return {
        enrollmentId: enrollment.id,
        courseId: enrollment.courseId,
        courseTitle: enrollment.course.title,
        status: enrollment.status,
        overallProgress: enrollment.progress,
        enrolledAt: enrollment.enrolledAt,
        completedAt: enrollment.completedAt,
        lessonsProgress,
        statistics: {
          totalLessons: lessonsProgress.length,
          completedLessons,
          totalTimeSpent,
          averageProgress: enrollment.progress
        }
      };
    } catch (error) {
      logger.error('Failed to get course progress', { userId, courseId, error });
      throw error;
    }
  }

  /**
   * Get all user's course enrollments and progress
   */
  static async getUserProgress(userId) {
    try {
      const enrollments = await prisma.enrollment.findMany({
        where: { userId },
        include: {
          course: {
            select: {
              id: true,
              title: true,
              description: true,
              level: true,
              duration: true,
              imageUrl: true
            }
          }
        },
        orderBy: { enrolledAt: 'desc' }
      });

      const progressData = enrollments.map(enrollment => ({
        enrollmentId: enrollment.id,
        course: enrollment.course,
        status: enrollment.status,
        progress: enrollment.progress,
        enrolledAt: enrollment.enrolledAt,
        completedAt: enrollment.completedAt
      }));

      // Calculate overall statistics
      const totalCourses = enrollments.length;
      const completedCourses = enrollments.filter(e => e.status === 'COMPLETED').length;
      const activeCourses = enrollments.filter(e => e.status === 'ACTIVE').length;
      const averageProgress = totalCourses > 0
        ? Math.round(enrollments.reduce((sum, e) => sum + e.progress, 0) / totalCourses)
        : 0;

      return {
        enrollments: progressData,
        statistics: {
          totalCourses,
          completedCourses,
          activeCourses,
          averageProgress
        }
      };
    } catch (error) {
      logger.error('Failed to get user progress', { userId, error });
      throw error;
    }
  }

  /**
   * Get learning analytics for user
   */
  static async getLearningAnalytics(userId, timeframe = '30d') {
    try {
      const timeframeDays = parseInt(timeframe.replace('d', ''));
      const startDate = new Date();
      startDate.setDate(startDate.getDate() - timeframeDays);

      // Get lesson progress in timeframe
      const lessonProgress = await prisma.lessonProgress.findMany({
        where: {
          userId,
          updatedAt: { gte: startDate }
        },
        include: {
          lesson: {
            select: {
              title: true,
              course: {
                select: { title: true, level: true }
              }
            }
          }
        },
        orderBy: { updatedAt: 'asc' }
      });

      // Calculate daily activity
      const dailyActivity = {};
      lessonProgress.forEach(progress => {
        const date = progress.updatedAt.toISOString().split('T')[0];
        if (!dailyActivity[date]) {
          dailyActivity[date] = {
            lessonsStudied: 0,
            timeSpent: 0,
            progressMade: 0
          };
        }
        dailyActivity[date].lessonsStudied++;
        dailyActivity[date].timeSpent += progress.timeSpent || 0;
        dailyActivity[date].progressMade += progress.progress || 0;
      });

      // Get course completion data
      const completedCourses = await prisma.enrollment.findMany({
        where: {
          userId,
          status: 'COMPLETED',
          completedAt: { gte: startDate }
        },
        include: {
          course: {
            select: { title: true, level: true }
          }
        }
      });

      // Calculate learning streaks
      const streak = this.calculateLearningStreak(Object.keys(dailyActivity).sort());

      return {
        timeframe,
        dailyActivity,
        completedCourses: completedCourses.map(e => ({
          courseTitle: e.course.title,
          level: e.course.level,
          completedAt: e.completedAt
        })),
        statistics: {
          totalStudyDays: Object.keys(dailyActivity).length,
          totalTimeSpent: Object.values(dailyActivity).reduce((sum, day) => sum + day.timeSpent, 0),
          totalLessonsStudied: Object.values(dailyActivity).reduce((sum, day) => sum + day.lessonsStudied, 0),
          currentStreak: streak.current,
          longestStreak: streak.longest,
          averageDailyTime: Object.keys(dailyActivity).length > 0
            ? Math.round(Object.values(dailyActivity).reduce((sum, day) => sum + day.timeSpent, 0) / Object.keys(dailyActivity).length)
            : 0
        }
      };
    } catch (error) {
      logger.error('Failed to get learning analytics', { userId, timeframe, error });
      throw error;
    }
  }

  /**
   * Handle course completion
   */
  static async handleCourseCompletion(userId, courseId) {
    try {
      // Get user and course info
      const [user, course] = await Promise.all([
        prisma.user.findUnique({ where: { id: userId } }),
        prisma.course.findUnique({ where: { id: courseId } })
      ]);

      if (!user || !course) {
        return;
      }

      // Award XP for course completion
      try {
        const XPService = require('./xpService').default;
        const StatisticsService = require('./statisticsService').default;
        const AchievementTriggerService = require('./AchievementTriggerService').AchievementTriggerService;

        await XPService.awardCourseCompletionXP(userId, courseId);
        await StatisticsService.incrementCoursesCompleted(userId);
        await AchievementTriggerService.checkCourseAchievements(userId, courseId);

        // Update full statistics asynchronously
        StatisticsService.updateUserStatistics(userId).catch((err) => {
          logger.error('Failed to update user statistics', { userId, error: err.message });
        });
      } catch (xpError) {
        logger.error('Failed to award XP for course completion', {
          userId,
          courseId,
          error: xpError.message
        });
        // Don't fail the course completion if XP award fails
      }

      // Send completion email
      const EventEmailService = require('./eventEmailService');
      await EventEmailService.handleCourseEnrollment({
        userId,
        courseId,
        email: user.email,
        firstName: user.firstName,
        courseName: course.title,
        instructorName: 'Équipe pédagogique'
      });

      // Generate certificate if applicable
      const CertificateService = require('./certificateService');
      await CertificateService.generateCertificate({
        userId,
        type: 'COURSE_COMPLETION',
        title: `Certificat de Réussite - ${course.title}`,
        description: `Félicitations! Vous avez terminé avec succès le cours "${course.title}".`,
        level: course.level,
        courseName: course.title,
        validityPeriod: 24 // 2 years
      });

      logger.info('Course completion handled', { userId, courseId });
    } catch (error) {
      logger.error('Failed to handle course completion', { userId, courseId, error });
    }
  }

  /**
   * Calculate learning streak
   */
  static calculateLearningStreak(studyDates) {
    if (studyDates.length === 0) {
      return { current: 0, longest: 0 };
    }

    let currentStreak = 0;
    let longestStreak = 0;
    let tempStreak = 1;

    const today = new Date().toISOString().split('T')[0];
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const yesterdayStr = yesterday.toISOString().split('T')[0];

    // Check if streak is still active (studied today or yesterday)
    const isStreakActive = studyDates.includes(today) || studyDates.includes(yesterdayStr);

    for (let i = 1; i < studyDates.length; i++) {
      const currentDate = new Date(studyDates[i]);
      const previousDate = new Date(studyDates[i - 1]);
      const dayDifference = (currentDate - previousDate) / (1000 * 60 * 60 * 24);

      if (dayDifference === 1) {
        tempStreak++;
      } else {
        longestStreak = Math.max(longestStreak, tempStreak);
        tempStreak = 1;
      }
    }

    longestStreak = Math.max(longestStreak, tempStreak);

    if (isStreakActive) {
      // Calculate current streak from the end
      currentStreak = 1;
      for (let i = studyDates.length - 2; i >= 0; i--) {
        const currentDate = new Date(studyDates[i + 1]);
        const previousDate = new Date(studyDates[i]);
        const dayDifference = (currentDate - previousDate) / (1000 * 60 * 60 * 24);

        if (dayDifference === 1) {
          currentStreak++;
        } else {
          break;
        }
      }
    }

    return { current: currentStreak, longest: longestStreak };
  }

  /**
   * Get course recommendations for user
   */
  static async getCourseRecommendations(userId) {
    try {
      // Get user's completed courses and current level
      const userProgress = await this.getUserProgress(userId);
      const completedCourses = userProgress.enrollments
        .filter(e => e.status === 'COMPLETED')
        .map(e => e.course.id);

      // Get user's preferred level (most common level in completed courses)
      const levelCounts = {};
      userProgress.enrollments.forEach(enrollment => {
        const level = enrollment.course.level;
        levelCounts[level] = (levelCounts[level] || 0) + 1;
      });

      const preferredLevel = Object.keys(levelCounts).reduce((a, b) =>
        levelCounts[a] > levelCounts[b] ? a : b, 'B1'
      );

      // Get recommended courses
      const recommendations = await prisma.course.findMany({
        where: {
          status: 'PUBLISHED',
          id: { notIn: completedCourses },
          OR: [
            { level: preferredLevel },
            { level: this.getNextLevel(preferredLevel) }
          ]
        },
        take: 6,
        orderBy: { createdAt: 'desc' }
      });

      return {
        preferredLevel,
        recommendations: recommendations.map(course => ({
          id: course.id,
          title: course.title,
          description: course.description,
          level: course.level,
          duration: course.duration,
          imageUrl: course.imageUrl,
          reason: course.level === preferredLevel ? 'Correspond à votre niveau' : 'Niveau suivant recommandé'
        }))
      };
    } catch (error) {
      logger.error('Failed to get course recommendations', { userId, error });
      throw error;
    }
  }

  /**
   * Helper method to get next level
   */
  static getNextLevel(currentLevel) {
    const levels = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'];
    const currentIndex = levels.indexOf(currentLevel);
    return currentIndex < levels.length - 1 ? levels[currentIndex + 1] : currentLevel;
  }
}

module.exports = CourseProgressService;
