import { PrismaClient } from '@prisma/client';
import { logger } from '@shared/utils/logger';

const prisma = new PrismaClient();

/**
 * XP Reward Rules
 * Defines how much XP is awarded for different actions
 */
export const XP_REWARDS = {
    // Test completion: 10 XP per 10% score (max 100 XP for perfect score)
    TEST_COMPLETION: (score: number) => Math.floor(score / 10) * 10,

    // Course-related
    COURSE_LESSON_COMPLETION: 50,
    COURSE_COMPLETION: 200,

    // Achievements
    ACHIEVEMENT_UNLOCK: (points: number) => points,

    // Daily goals
    DAILY_GOAL_COMPLETE: 25,

    // Study streaks
    STUDY_STREAK_MILESTONE: (days: number) => {
        if (days >= 30) return 150;
        if (days >= 14) return 75;
        if (days >= 7) return 35;
        return days * 5; // 5 XP per day for streaks < 7 days
    },

    // Simulations
    SIMULATION_COMPLETION: (score: number) => Math.floor(score / 5) * 5, // 5 XP per 5% score

    // Live sessions
    LIVE_SESSION_ATTENDANCE: 30,
};

/**
 * XP Service
 * Handles all XP-related operations
 */
export class XPService {
    /**
     * Award XP to a user
     * @param userId - User ID
     * @param amount - XP amount to award
     * @param source - Source of XP (TEST_COMPLETION, COURSE_COMPLETION, etc.)
     * @param sourceId - ID of the source (test ID, course ID, etc.)
     * @param description - Human-readable description
     * @param metadata - Additional data (score, level, etc.)
     * @returns XP transaction record
     */
    static async awardXP(
        userId: string,
        amount: number,
        source: string,
        sourceId?: string,
        description?: string,
        metadata?: any
    ) {
        try {
            // Validate amount
            if (amount <= 0) {
                logger.warn('Attempted to award non-positive XP', { userId, amount, source });
                return null;
            }

            // Create idempotency key to prevent duplicate awards
            const idempotencyKey = sourceId ? `${userId}-${source}-${sourceId}` : null;

            // Check if XP already awarded for this action
            if (idempotencyKey) {
                const existing = await prisma.xPTransaction.findFirst({
                    where: {
                        userId,
                        source,
                        sourceId
                    }
                });

                if (existing) {
                    logger.info('XP already awarded for this action', { userId, source, sourceId });
                    return existing;
                }
            }

            // Create XP transaction
            const transaction = await prisma.xPTransaction.create({
                data: {
                    userId,
                    amount,
                    source,
                    sourceId,
                    description: description || `Earned ${amount} XP from ${source}`,
                    metadata: metadata || {}
                }
            });

            // Update user's XP totals
            await prisma.user.update({
                where: { id: userId },
                data: {
                    totalXP: { increment: amount },
                    weeklyXP: { increment: amount },
                    monthlyXP: { increment: amount }
                }
            });

            // Invalidate caches after XP update
            const CacheService = require('./CacheService').default;
            await require('./CacheService').cacheService.delete(CacheService.getUserStatsKey(userId));
            await require('./CacheService').cacheService.delete(CacheService.getDashboardKey(userId));
            await require('./CacheService').cacheService.delete(CacheService.getXPKey(userId));

            // Emit real-time event to user via Socket.IO
            try {
                const socketService = require('./socketService');
                const user = await prisma.user.findUnique({
                    where: { id: userId },
                    select: { totalXP: true, weeklyXP: true, monthlyXP: true }
                });

                if (user && socketService.emitToUser) {
                    socketService.emitToUser(userId, 'xp:awarded', {
                        amount,
                        source,
                        totalXP: user.totalXP,
                        weeklyXP: user.weeklyXP,
                        monthlyXP: user.monthlyXP,
                        timestamp: new Date()
                    });
                }
            } catch (socketError: any) {
                logger.warn('Failed to emit XP event via socket', {
                    userId,
                    error: socketError.message
                });
            }

            // Emit Pusher event for frontend real-time updates (Snapshot, SmartDashboard)
            try {
                const { pusher } = require('./PusherService');
                if (pusher) {
                    const user = await prisma.user.findUnique({
                        where: { id: userId },
                        select: { totalXP: true, weeklyXP: true, monthlyXP: true }
                    });
                    if (user) {
                        pusher.trigger(`private-${userId}`, 'xp-updated', {
                            totalXP: user.totalXP,
                            weeklyXP: user.weeklyXP,
                            monthlyXP: user.monthlyXP,
                            amount,
                            source,
                            timestamp: new Date().toISOString()
                        }).catch(() => {});
                    }
                }
            } catch (pusherError: any) {
                logger.warn('Failed to emit XP event via Pusher', {
                    userId,
                    error: pusherError.message
                });
            }

            logger.info('XP awarded successfully and caches invalidated', {
                userId,
                amount,
                source,
                sourceId,
                transactionId: transaction.id
            });

            return transaction;
        } catch (error: any) {
            logger.error('Failed to award XP', {
                userId,
                amount,
                source,
                error: error.message
            });
            throw error;
        }
    }

    /**
     * Get user's total XP
     * @param userId - User ID
     * @returns Object with totalXP, weeklyXP, monthlyXP
     */
    static async getUserXP(userId: string) {
        try {
            const user = await prisma.user.findUnique({
                where: { id: userId },
                select: {
                    totalXP: true,
                    weeklyXP: true,
                    monthlyXP: true
                }
            });

            if (!user) {
                throw new Error('User not found');
            }

            return {
                totalXP: user.totalXP,
                weeklyXP: user.weeklyXP,
                monthlyXP: user.monthlyXP
            };
        } catch (error: any) {
            logger.error('Failed to get user XP', { userId, error: error.message });
            throw error;
        }
    }

    /**
     * Get XP transaction history for user
     * @param userId - User ID
     * @param limit - Number of transactions to return
     * @returns Array of XP transactions
     */
    static async getXPHistory(userId: string, limit: number = 50) {
        try {
            const transactions = await prisma.xPTransaction.findMany({
                where: { userId },
                orderBy: { createdAt: 'desc' },
                take: limit
            });

            return transactions;
        } catch (error: any) {
            logger.error('Failed to get XP history', { userId, error: error.message });
            throw error;
        }
    }

    /**
     * Get XP leaderboard
     * @param limit - Number of top users to return
     * @returns Array of users with their XP
     */
    static async getLeaderboard(limit: number = 10) {
        try {
            const topUsers = await prisma.user.findMany({
                where: {
                    role: 'STUDENT',
                    status: 'ACTIVE'
                },
                select: {
                    id: true,
                    firstName: true,
                    lastName: true,
                    profileImage: true,
                    totalXP: true,
                    weeklyXP: true
                },
                orderBy: { totalXP: 'desc' },
                take: limit
            });

            return topUsers.map((user, index) => ({
                rank: index + 1,
                userId: user.id,
                name: `${user.firstName} ${user.lastName}`,
                profileImage: user.profileImage,
                totalXP: user.totalXP,
                weeklyXP: user.weeklyXP
            }));
        } catch (error: any) {
            logger.error('Failed to get leaderboard', { error: error.message });
            throw error;
        }
    }

    /**
     * Reset weekly XP for all users
     * Should be called by a cron job every Monday at midnight
     */
    static async resetWeeklyXP() {
        try {
            const result = await prisma.user.updateMany({
                data: { weeklyXP: 0 }
            });

            logger.info('Weekly XP reset completed', { usersUpdated: result.count });
            return result;
        } catch (error: any) {
            logger.error('Failed to reset weekly XP', { error: error.message });
            throw error;
        }
    }

    /**
     * Reset monthly XP for all users
     * Should be called by a cron job on the 1st of each month
     */
    static async resetMonthlyXP() {
        try {
            const result = await prisma.user.updateMany({
                data: { monthlyXP: 0 }
            });

            logger.info('Monthly XP reset completed', { usersUpdated: result.count });
            return result;
        } catch (error: any) {
            logger.error('Failed to reset monthly XP', { error: error.message });
            throw error;
        }
    }

    /**
     * Award XP for test completion
     * @param userId - User ID
     * @param testId - Test ID
     * @param score - Test score (0-100)
     */
    static async awardTestCompletionXP(userId: string, testId: string, score: number) {
        const xpAmount = XP_REWARDS.TEST_COMPLETION(score);
        return this.awardXP(
            userId,
            xpAmount,
            'TEST_COMPLETION',
            testId,
            `Completed test with ${score}% score`,
            { score, testId }
        );
    }

    /**
     * Award XP for course lesson completion
     * @param userId - User ID
     * @param lessonId - Lesson ID
     */
    static async awardLessonCompletionXP(userId: string, lessonId: string) {
        return this.awardXP(
            userId,
            XP_REWARDS.COURSE_LESSON_COMPLETION,
            'LESSON_COMPLETION',
            lessonId,
            'Completed a course lesson',
            { lessonId }
        );
    }

    /**
     * Award XP for course completion
     * @param userId - User ID
     * @param courseId - Course ID
     */
    static async awardCourseCompletionXP(userId: string, courseId: string) {
        return this.awardXP(
            userId,
            XP_REWARDS.COURSE_COMPLETION,
            'COURSE_COMPLETION',
            courseId,
            'Completed a full course',
            { courseId }
        );
    }

    /**
     * Award XP for achievement unlock
     * @param userId - User ID
     * @param achievementId - Achievement ID
     * @param points - Achievement points
     */
    static async awardAchievementXP(userId: string, achievementId: string, points: number) {
        return this.awardXP(
            userId,
            XP_REWARDS.ACHIEVEMENT_UNLOCK(points),
            'ACHIEVEMENT',
            achievementId,
            'Unlocked an achievement',
            { achievementId, points }
        );
    }

    /**
     * Award XP for daily goal completion
     * @param userId - User ID
     * @param goalId - Goal ID
     */
    static async awardDailyGoalXP(userId: string, goalId: string) {
        return this.awardXP(
            userId,
            XP_REWARDS.DAILY_GOAL_COMPLETE,
            'DAILY_GOAL',
            goalId,
            'Completed daily goal',
            { goalId }
        );
    }

    /**
     * Award XP for study streak milestone
     * @param userId - User ID
     * @param streakDays - Number of consecutive days
     */
    static async awardStreakMilestoneXP(userId: string, streakDays: number) {
        const xpAmount = XP_REWARDS.STUDY_STREAK_MILESTONE(streakDays);
        return this.awardXP(
            userId,
            xpAmount,
            'STUDY_STREAK',
            `streak-${streakDays}`,
            `Reached ${streakDays}-day study streak`,
            { streakDays }
        );
    }

    /**
     * Award XP for live session attendance
     * @param userId - User ID
     * @param sessionId - Live session ID
     */
    static async awardLiveSessionAttendanceXP(userId: string, sessionId: string) {
        return this.awardXP(
            userId,
            XP_REWARDS.LIVE_SESSION_ATTENDANCE,
            'LIVE_SESSION',
            sessionId,
            'Attended a live session',
            { sessionId }
        );
    }

    /**
     * Award XP for simulation completion
     * @param userId - User ID
     * @param simulationId - Simulation ID
     * @param score - Simulation score (0-100)
     */
    static async awardSimulationXP(userId: string, simulationId: string, score: number) {
        const xpAmount = XP_REWARDS.SIMULATION_COMPLETION(score);
        return this.awardXP(
            userId,
            xpAmount,
            'SIMULATION',
            simulationId,
            `Completed simulation with ${score}% score`,
            { score, simulationId }
        );
    }
}

export default XPService;
