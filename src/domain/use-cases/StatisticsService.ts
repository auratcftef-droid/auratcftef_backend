import { PrismaClient } from '@prisma/client';
import { logger } from '@shared/utils/logger';

const prisma = new PrismaClient();

/**
 * Statistics Service
 * Handles user statistics calculation and caching for dashboard
 */
export class StatisticsService {
    /**
     * Initialize statistics for a new user
     * @param userId - User ID
     */
    static async initializeUserStatistics(userId: string) {
        try {
            const existing = await prisma.userStatistics.findUnique({
                where: { userId }
            });

            if (existing) {
                logger.info('User statistics already exist', { userId });
                return existing;
            }

            const statistics = await prisma.userStatistics.create({
                data: { userId }
            });

            logger.info('User statistics initialized', { userId });
            return statistics;
        } catch (error: any) {
            logger.error('Failed to initialize user statistics', {
                userId,
                error: error.message
            });
            throw error;
        }
    }

    /**
     * Update all user statistics
     * Recalculates everything from scratch
     * @param userId - User ID
     */
    static async updateUserStatistics(userId: string) {
        try {
            // Ensure statistics record exists
            await this.initializeUserStatistics(userId);

            // Calculate all statistics
            const [
                weeklyProgress,
                averageScore,
                studyStreak,
                totalStudyTime,
                testsCompleted,
                coursesCompleted,
                lessonsCompleted,
                simulationsUsed,
                achievementsCount,
                { strongAreas, weakAreas }
            ] = await Promise.all([
                this.calculateWeeklyProgress(userId),
                this.calculateAverageScore(userId),
                this.calculateStudyStreak(userId),
                this.calculateTotalStudyTime(userId),
                this.countTestsCompleted(userId),
                this.countCoursesCompleted(userId),
                this.countLessonsCompleted(userId),
                this.countSimulationsUsed(userId),
                this.countAchievements(userId),
                this.identifyStrengthsAndWeaknesses(userId)
            ]);

            // Update statistics
            const updated = await prisma.userStatistics.update({
                where: { userId },
                data: {
                    weeklyProgress,
                    averageScore,
                    studyStreak: studyStreak.current,
                    longestStreak: Math.max(studyStreak.longest, studyStreak.current),
                    totalStudyTime,
                    testsCompleted,
                    coursesCompleted,
                    lessonsCompleted,
                    simulationsUsed,
                    achievementsCount,
                    lastStudyDate: studyStreak.lastStudyDate,
                    strongAreas,
                    weakAreas
                }
            });

            // Invalidate cache after update
            const CacheService = require('./CacheService').default;
            await require('./CacheService').cacheService.delete(CacheService.getUserStatsKey(userId));
            await require('./CacheService').cacheService.delete(CacheService.getDashboardKey(userId));

            // Check streak achievements when streak increases
            if (studyStreak.current > 0) {
                try {
                    const AchievementTriggerService = require('./AchievementTriggerService').AchievementTriggerService;
                    await AchievementTriggerService.checkStreakAchievements(userId, studyStreak.current);
                } catch (achievementError: any) {
                    logger.error('Failed to check streak achievements', { userId, error: achievementError.message });
                }
            }

            logger.info('User statistics updated and cache invalidated', { userId });
            return updated;
        } catch (error: any) {
            logger.error('Failed to update user statistics', {
                userId,
                error: error.message
            });
            throw error;
        }
    }

    /**
     * Calculate weekly progress (% improvement vs last week)
     * @param userId - User ID
     */
    static async calculateWeeklyProgress(userId: string): Promise<number> {
        try {
            const now = new Date();
            const oneWeekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
            const twoWeeksAgo = new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000);

            // Get tests from this week
            const thisWeekTests = await prisma.testAttempt.findMany({
                where: {
                    userId,
                    completedAt: { gte: oneWeekAgo }
                },
                select: { score: true }
            });

            // Get tests from last week
            const lastWeekTests = await prisma.testAttempt.findMany({
                where: {
                    userId,
                    completedAt: { gte: twoWeeksAgo, lt: oneWeekAgo }
                },
                select: { score: true }
            });

            if (thisWeekTests.length === 0) return 0;

            const thisWeekAvg =
                thisWeekTests.reduce((sum, t) => sum + (t.score || 0), 0) / thisWeekTests.length;

            if (lastWeekTests.length === 0) return thisWeekAvg;

            const lastWeekAvg =
                lastWeekTests.reduce((sum, t) => sum + (t.score || 0), 0) / lastWeekTests.length;

            // Calculate percentage improvement
            const improvement = ((thisWeekAvg - lastWeekAvg) / lastWeekAvg) * 100;
            return Math.round(Math.max(0, Math.min(100, improvement)));
        } catch (error: any) {
            logger.error('Failed to calculate weekly progress', { userId, error: error.message });
            return 0;
        }
    }

    /**
     * Calculate average test score (last 30 days)
     * @param userId - User ID
     */
    static async calculateAverageScore(userId: string): Promise<number> {
        try {
            const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

            const result = await prisma.testAttempt.aggregate({
                where: {
                    userId,
                    completedAt: { gte: thirtyDaysAgo }
                },
                _avg: { score: true }
            });

            return Math.round(result._avg.score || 0);
        } catch (error: any) {
            logger.error('Failed to calculate average score', { userId, error: error.message });
            return 0;
        }
    }

    /**
     * Calculate study streak
     * @param userId - User ID
     */
    static async calculateStudyStreak(userId: string): Promise<{
        current: number;
        longest: number;
        lastStudyDate: Date | null;
    }> {
        try {
            // Get all study dates (from UserProgress)
            const progressRecords = await prisma.userProgress.findMany({
                where: { userId },
                select: { lastAccessAt: true },
                orderBy: { lastAccessAt: 'desc' }
            });

            if (progressRecords.length === 0) {
                return { current: 0, longest: 0, lastStudyDate: null };
            }

            // Extract unique dates
            const studyDates = Array.from(
                new Set(
                    progressRecords.map((p) => p.lastAccessAt.toISOString().split('T')[0])
                )
            ).sort();

            const lastStudyDate = progressRecords[0].lastAccessAt;

            // Check if streak is still active
            const today = new Date().toISOString().split('T')[0];
            const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000)
                .toISOString()
                .split('T')[0];
            const isStreakActive =
                studyDates.includes(today) || studyDates.includes(yesterday);

            let currentStreak = 0;
            let longestStreak = 0;
            let tempStreak = 1;

            // Calculate streaks
            for (let i = 1; i < studyDates.length; i++) {
                const currentDate = new Date(studyDates[i]);
                const previousDate = new Date(studyDates[i - 1]);
                const dayDifference =
                    (currentDate.getTime() - previousDate.getTime()) / (1000 * 60 * 60 * 24);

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
                    const dayDifference =
                        (currentDate.getTime() - previousDate.getTime()) / (1000 * 60 * 60 * 24);

                    if (dayDifference === 1) {
                        currentStreak++;
                    } else {
                        break;
                    }
                }
            }

            return { current: currentStreak, longest: longestStreak, lastStudyDate };
        } catch (error: any) {
            logger.error('Failed to calculate study streak', { userId, error: error.message });
            return { current: 0, longest: 0, lastStudyDate: null };
        }
    }

    /**
     * Calculate total study time (in minutes)
     * @param userId - User ID
     */
    static async calculateTotalStudyTime(userId: string): Promise<number> {
        try {
            const result = await prisma.userProgress.aggregate({
                where: { userId },
                _sum: { timeSpent: true }
            });

            return result._sum.timeSpent || 0;
        } catch (error: any) {
            logger.error('Failed to calculate total study time', { userId, error: error.message });
            return 0;
        }
    }

    /**
     * Count tests completed
     * @param userId - User ID
     */
    static async countTestsCompleted(userId: string): Promise<number> {
        try {
            return await prisma.testAttempt.count({
                where: { userId, completedAt: { not: null } }
            });
        } catch (error: any) {
            logger.error('Failed to count tests completed', { userId, error: error.message });
            return 0;
        }
    }

    /**
     * Count courses completed
     * @param userId - User ID
     */
    static async countCoursesCompleted(userId: string): Promise<number> {
        try {
            return await prisma.courseEnrollment.count({
                where: { userId, status: 'COMPLETED' }
            });
        } catch (error: any) {
            logger.error('Failed to count courses completed', { userId, error: error.message });
            return 0;
        }
    }

    /**
     * Count lessons completed
     * @param userId - User ID
     */
    static async countLessonsCompleted(userId: string): Promise<number> {
        try {
            return await prisma.userProgress.count({
                where: {
                    userId,
                    contentType: 'LESSON', // If this is causing issues, check the enum in schema
                    progressPercentage: 100
                }
            });
        } catch (error: any) {
            logger.error('Failed to count lessons completed', { userId, error: error.message });
            return 0;
        }
    }

    /**
     * Count simulations used
     * @param userId - User ID
     */
    static async countSimulationsUsed(userId: string): Promise<number> {
        try {
            // Count immigration simulations
            const immigrationCount = await prisma.immigrationSimulation.count({
                where: { userId, status: 'COMPLETED' }
            });

            // Could add other simulation types here
            return immigrationCount;
        } catch (error: any) {
            logger.error('Failed to count simulations used', { userId, error: error.message });
            return 0;
        }
    }

    /**
     * Count achievements unlocked
     * @param userId - User ID
     */
    static async countAchievements(userId: string): Promise<number> {
        try {
            return await prisma.userAchievement.count({
                where: { userId, isUnlocked: true }
            });
        } catch (error: any) {
            logger.error('Failed to count achievements', { userId, error: error.message });
            return 0;
        }
    }

    /**
     * Identify top 3 strong and weak areas
     * @param userId - User ID
     */
    static async identifyStrengthsAndWeaknesses(userId: string): Promise<{
        strongAreas: string[];
        weakAreas: string[];
    }> {
        try {
            // Get recent test attempts with categories
            const tests = await prisma.testAttempt.findMany({
                where: {
                    userId,
                    completedAt: { not: null }
                },
                include: {
                    test: {
                        select: { category: true }
                    }
                },
                orderBy: { completedAt: 'desc' },
                take: 50
            });

            if (tests.length === 0) {
                return { strongAreas: [], weakAreas: [] };
            }

            // Group by category and calculate average scores
            const categoryScores: { [key: string]: { total: number; count: number } } = {};

            tests.forEach((test) => {
                const category = test.test.category || 'General';
                if (!categoryScores[category]) {
                    categoryScores[category] = { total: 0, count: 0 };
                }
                categoryScores[category].total += test.score || 0;
                categoryScores[category].count += 1;
            });

            // Calculate averages
            const categoryAverages = Object.entries(categoryScores).map(([category, data]) => ({
                category,
                average: data.total / data.count
            }));

            // Sort by average score
            categoryAverages.sort((a, b) => b.average - a.average);

            // Top 3 are strong areas, bottom 3 are weak areas
            const strongAreas = categoryAverages.slice(0, 3).map((c) => c.category);
            const weakAreas = categoryAverages.slice(-3).reverse().map((c) => c.category);

            return { strongAreas, weakAreas };
        } catch (error: any) {
            logger.error('Failed to identify strengths and weaknesses', {
                userId,
                error: error.message
            });
            return { strongAreas: [], weakAreas: [] };
        }
    }

    /**
     * Get user statistics
     * @param userId - User ID
     * @param forceRefresh - Force recalculation
     */
    static async getUserStatistics(userId: string, forceRefresh: boolean = false) {
        try {
            const CacheService = require('./CacheService').default;
            const cacheKey = CacheService.getUserStatsKey(userId);

            // Check cache first (unless force refresh)
            if (!forceRefresh) {
                const cached = await require('./CacheService').cacheService.get(cacheKey);
                if (cached) {
                    logger.info('Statistics cache hit', { userId });
                    return cached;
                }
            }

            // Cache miss or force refresh - fetch from database
            let statistics = await prisma.userStatistics.findUnique({
                where: { userId }
            });

            if (!statistics) {
                statistics = await this.updateUserStatistics(userId);
            }

            // Cache the result for 5 minutes
            await require('./CacheService').cacheService.set(cacheKey, statistics, 5 * 60 * 1000);
            logger.info('Statistics cached', { userId });

            return statistics;
        } catch (error: any) {
            logger.error('Failed to get user statistics', { userId, error: error.message });
            throw error;
        }
    }

    /**
     * Increment tests completed counter
     * @param userId - User ID
     */
    static async incrementTestsCompleted(userId: string) {
        try {
            await this.initializeUserStatistics(userId);

            await prisma.userStatistics.update({
                where: { userId },
                data: { testsCompleted: { increment: 1 } }
            });

            logger.info('Tests completed incremented', { userId });
        } catch (error: any) {
            logger.error('Failed to increment tests completed', {
                userId,
                error: error.message
            });
        }
    }

    /**
     * Increment courses completed counter
     * @param userId - User ID
     */
    static async incrementCoursesCompleted(userId: string) {
        try {
            await this.initializeUserStatistics(userId);

            await prisma.userStatistics.update({
                where: { userId },
                data: { coursesCompleted: { increment: 1 } }
            });

            logger.info('Courses completed incremented', { userId });
        } catch (error: any) {
            logger.error('Failed to increment courses completed', {
                userId,
                error: error.message
            });
        }
    }

    /**
     * Add study time
     * @param userId - User ID
     * @param minutes - Minutes to add
     */
    static async addStudyTime(userId: string, minutes: number) {
        try {
            await this.initializeUserStatistics(userId);

            await prisma.userStatistics.update({
                where: { userId },
                data: {
                    totalStudyTime: { increment: minutes },
                    lastStudyDate: new Date()
                }
            });

            logger.info('Study time added', { userId, minutes });
        } catch (error: any) {
            logger.error('Failed to add study time', { userId, error: error.message });
        }
    }
}

export default StatisticsService;
