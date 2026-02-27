import { prisma } from '@/lib/prisma'
import { logger } from '@shared/utils/logger'

export class AchievementService {
  // Get recent achievements for user
  static async getRecentAchievements(userId: string) {
    try {
      const recentAchievements = await prisma.userAchievement.findMany({
        where: {
          userId: userId,
          isUnlocked: true, // Only get unlocked achievements
          unlockedAt: { not: null } // Ensure unlockedAt is not null for ordering
        },
        include: {
          achievement: true
        },
        orderBy: {
          unlockedAt: 'desc'
        },
        take: 5
      })

      // Return empty array if no achievements found (not an error)
      if (!recentAchievements || recentAchievements.length === 0) {
        return []
      }

      return recentAchievements.map(ua => ({
        id: ua.id,
        title: ua.achievement.name,
        description: ua.achievement.description,
        icon: ua.achievement.icon,
        category: ua.achievement.category,
        points: ua.achievement.points,
        earnedAt: ua.unlockedAt,
        progress: ua.progress,
        isCompleted: ua.isUnlocked
      }))
    } catch (error: any) {
      // If database connection error, return empty array instead of throwing
      if (error?.code === 'P1001' || error?.message?.includes('Can\'t reach database')) {
        logger.warn('Database connection error, returning empty achievements array:', error.message)
        return []
      }
      logger.error('Error getting recent achievements:', error)
      // Return empty array on any error to prevent 500 errors
      return []
    }
  }

  // Get all achievements for user
  static async getAllAchievements(userId: string) {
    try {
      const userAchievements = await prisma.userAchievement.findMany({
        where: {
          userId: userId
        },
        include: {
          achievement: true
        },
        orderBy: [
          { isUnlocked: 'desc' }, // Unlocked first
          { unlockedAt: 'desc' } // Then by unlock date
        ]
      })

      return userAchievements.map(ua => ({
        id: ua.id,
        title: ua.achievement.name,
        description: ua.achievement.description,
        icon: ua.achievement.icon,
        category: ua.achievement.category,
        points: ua.achievement.points,
        earnedAt: ua.unlockedAt,
        progress: ua.progress,
        isCompleted: ua.isUnlocked
      }))
    } catch (error) {
      logger.error('Error getting all achievements:', error)
      throw error
    }
  }

  // Get achievement progress
  static async getAchievementProgress(userId: string) {
    try {
      const totalAchievements = await prisma.achievement.count()
      const completedAchievements = await prisma.userAchievement.count({
        where: {
          userId: userId,
          isUnlocked: true
        }
      })

      const totalPoints = await prisma.userAchievement.aggregate({
        where: {
          userId: userId,
          isUnlocked: true
        },
        _sum: {
          progress: true
        }
      })

      return {
        totalAchievements,
        completedAchievements,
        totalPoints: totalPoints._sum.progress || 0,
        completionPercentage: totalAchievements > 0 ? (completedAchievements / totalAchievements) * 100 : 0
      }
    } catch (error) {
      logger.error('Error getting achievement progress:', error)
      throw error
    }
  }

  // Get user's achievement summary for dashboard
  static async getAchievementSummary(userId: string) {
    try {
      const recentAchievements = await this.getRecentAchievements(userId)
      const progress = await this.getAchievementProgress(userId)

      return {
        recentAchievements,
        progress,
        totalPoints: progress.totalPoints,
        completionRate: progress.completionPercentage
      }
    } catch (error) {
      logger.error('Error getting achievement summary:', error)
      throw error
    }
  }

  // Unlock achievement for user and award XP
  static async unlockAchievement(userId: string, achievementId: string) {
    try {
      // Get achievement details
      const achievement = await prisma.achievement.findUnique({
        where: { id: achievementId }
      });

      if (!achievement) {
        throw new Error('Achievement not found');
      }

      // Check if already unlocked
      const existing = await prisma.userAchievement.findFirst({
        where: {
          userId,
          achievementId,
          isUnlocked: true
        }
      });

      if (existing) {
        logger.info('Achievement already unlocked', { userId, achievementId });
        return existing;
      }

      // Unlock achievement
      const userAchievement = await prisma.userAchievement.upsert({
        where: {
          userId_achievementId: {
            userId,
            achievementId
          }
        },
        update: {
          isUnlocked: true,
          unlockedAt: new Date(),
          progress: 100
        },
        create: {
          userId,
          achievementId,
          isUnlocked: true,
          unlockedAt: new Date(),
          progress: 100
        }
      });

      // Award XP for achievement
      try {
        const XPService = require('./XpService').default;
        const StatisticsService = require('./StatisticsService').default;

        await XPService.awardAchievementXP(userId, achievementId, achievement.points);

        // Update statistics asynchronously
        StatisticsService.updateUserStatistics(userId).catch((err: any) => {
          logger.error('Failed to update user statistics', { userId, error: err.message });
        });
      } catch (xpError: any) {
        logger.error('Failed to award XP for achievement unlock', {
          userId,
          achievementId,
          points: achievement.points,
          error: xpError.message
        });
        // Don't fail the achievement unlock if XP award fails
      }

      // Emit real-time achievement unlock event
      try {
        const socketService = require('./socketService');
        if (socketService.emitToUser) {
          socketService.emitToUser(userId, 'achievement:unlocked', {
            achievement: {
              id: achievement.id,
              name: achievement.name,
              description: achievement.description,
              icon: achievement.icon || '🏆',
              points: achievement.points,
              color: '#2ECC71'
            },
            timestamp: new Date()
          });
        }
      } catch (socketError: any) {
        logger.warn('Failed to emit achievement event via socket', {
          userId,
          achievementId,
          error: socketError.message
        });
      }

      logger.info('Achievement unlocked successfully', {
        userId,
        achievementId,
        achievementName: achievement.name,
        points: achievement.points
      });

      return userAchievement;
    } catch (error) {
      logger.error('Error unlocking achievement:', error);
      throw error;
    }
  }

  // Update achievement progress
  static async updateAchievementProgress(userId: string, achievementId: string, progress: number) {
    try {
      const userAchievement = await prisma.userAchievement.upsert({
        where: {
          userId_achievementId: {
            userId,
            achievementId
          }
        },
        update: {
          progress: Math.min(progress, 100)
        },
        create: {
          userId,
          achievementId,
          progress: Math.min(progress, 100),
          isUnlocked: false
        }
      });

      // Auto-unlock if progress reaches 100%
      if (progress >= 100 && !userAchievement.isUnlocked) {
        return await this.unlockAchievement(userId, achievementId);
      }

      return userAchievement;
    } catch (error) {
      logger.error('Error updating achievement progress:', error);
      throw error;
    }
  }
}