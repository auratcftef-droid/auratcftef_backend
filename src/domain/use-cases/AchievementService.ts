import { prisma } from '@/lib/prisma'
import { logger } from '@shared/utils/logger'

export class AchievementService {
  // Get all achievements for user (with locked/unlocked status)
  static async getAllAchievements(userId: string) {
    try {
      // Get all achievement templates
      const allAchievements = await prisma.achievement.findMany({
        where: { isActive: true },
        orderBy: { points: 'asc' }
      });

      // Get user's unlocked achievements
      const userAchievements = await prisma.userAchievement.findMany({
        where: {
          userId: userId,
          isUnlocked: true
        }
      });

      // Create a map of unlocked achievement IDs
      const unlockedMap = new Map(
        userAchievements.map(ua => [ua.achievementId, ua])
      );

      // Merge all achievements with their status
      return allAchievements.map(achievement => {
        const userAch = unlockedMap.get(achievement.id);
        return {
          id: achievement.id,
          title: achievement.name,
          description: achievement.description,
          icon: achievement.icon,
          category: achievement.category,
          points: achievement.points,
          earnedAt: userAch?.unlockedAt || null,
          progress: userAch?.progress || 0,
          isCompleted: !!userAch,
          isLocked: !userAch,
          requirements: achievement.requirements
        };
      });
    } catch (error) {
      logger.error('Error getting all achievements:', error);
      throw error;
    }
  }

  // Get recent achievements (both locked and unlocked for display)
  static async getRecentAchievements(userId: string) {
    try {
      // Get ALL achievements (active ones) to show the user what they can unlock
      const allAchievements = await prisma.achievement.findMany({
        where: { isActive: true },
        orderBy: { points: 'asc' }
      });

      // Get user's unlocked achievements
      const userAchievements = await prisma.userAchievement.findMany({
        where: {
          userId: userId,
          isUnlocked: true
        }
      });

      // Create a map of unlocked achievement IDs
      const unlockedMap = new Map(
        userAchievements.map(ua => [ua.achievementId, ua])
      );

      // Return up to 6 achievements (mix of unlocked first, then locked to show progress)
      const achievements = allAchievements.map(achievement => {
        const userAch = unlockedMap.get(achievement.id);
        return {
          id: achievement.id,
          title: achievement.name,
          description: achievement.description,
          icon: achievement.icon,
          category: achievement.category,
          points: achievement.points,
          earnedAt: userAch?.unlockedAt || null,
          progress: userAch?.progress || 0,
          isCompleted: !!userAch,
          isLocked: !userAch
        };
      });

      // Sort: unlocked first (by date), then locked
      return achievements.sort((a, b) => {
        if (a.isCompleted && !b.isCompleted) return -1;
        if (!a.isCompleted && b.isCompleted) return 1;
        if (a.isCompleted && b.isCompleted) {
          return new Date(b.earnedAt || 0).getTime() - new Date(a.earnedAt || 0).getTime();
        }
        return 0;
      }).slice(0, 6);
    } catch (error: any) {
      // If database connection error, return empty array instead of throwing
      if (error?.code === 'P1001' || error?.message?.includes('Can\'t reach database')) {
        logger.warn('Database connection error, returning empty achievements array:', error.message);
        return [];
      }
      logger.error('Error getting recent achievements:', error);
      return [];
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