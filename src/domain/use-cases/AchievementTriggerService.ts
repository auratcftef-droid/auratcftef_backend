import { prisma } from '@/lib/prisma'
import { logger } from '@shared/utils/logger'

/**
 * AchievementTriggerService
 * Automatically evaluates and unlocks achievements based on user actions
 */
export class AchievementTriggerService {
  /**
   * Check and unlock achievements after test completion
   */
  static async checkTestAchievements(userId: string, testId: string, score: number) {
    try {
      const achievements = await prisma.achievement.findMany({
        where: {
          isActive: true,
          category: { in: ['TEST', 'ALL'] }
        }
      })

      const userStats = await this.getUserStats(userId)

      for (const achievement of achievements) {
        const requirements = achievement.requirements as any
        if (!requirements) continue

        const isUnlocked = await prisma.userAchievement.findFirst({
          where: { userId, achievementId: achievement.id, isUnlocked: true }
        })
        if (isUnlocked) continue

        let shouldUnlock = false
        let progress = 0

        // Achievement: Complete N tests
        if (requirements.type === 'complete_tests') {
          const completedTests = await prisma.testAttempt.count({
            where: { userId, completedAt: { not: null } }
          })
          progress = Math.min((completedTests / requirements.count) * 100, 100)
          shouldUnlock = completedTests >= requirements.count
        }

        // Achievement: Score 100% on a test
        if (requirements.type === 'perfect_score') {
          const perfectScores = await prisma.testAttempt.count({
            where: { userId, score: 100 }
          })
          progress = perfectScores > 0 ? 100 : 0
          shouldUnlock = score === 100
        }

        // Achievement: Score above threshold
        if (requirements.type === 'score_threshold') {
          const aboveThreshold = await prisma.testAttempt.count({
            where: { userId, score: { gte: requirements.threshold } }
          })
          progress = score >= requirements.threshold ? 100 : (score / requirements.threshold) * 100
          shouldUnlock = score >= requirements.threshold
        }

        // Update progress or unlock
        if (shouldUnlock) {
          await prisma.userAchievement.upsert({
            where: {
              userId_achievementId: { userId, achievementId: achievement.id }
            },
            update: { isUnlocked: true, unlockedAt: new Date(), progress: 100 },
            create: {
              userId,
              achievementId: achievement.id,
              isUnlocked: true,
              unlockedAt: new Date(),
              progress: 100
            }
          })
          logger.info('Achievement unlocked', { userId, achievement: achievement.name })
        } else {
          await prisma.userAchievement.upsert({
            where: {
              userId_achievementId: { userId, achievementId: achievement.id }
            },
            update: { progress },
            create: { userId, achievementId: achievement.id, progress }
          })
        }
      }
    } catch (error) {
      logger.error('Error checking test achievements', { userId, error })
    }
  }

  /**
   * Check and unlock achievements after course/lesson completion
   */
  static async checkCourseAchievements(userId: string, courseId?: string, lessonId?: string) {
    try {
      const achievements = await prisma.achievement.findMany({
        where: {
          isActive: true,
          category: { in: ['COURSE', 'ALL'] }
        }
      })

      for (const achievement of achievements) {
        const requirements = achievement.requirements as any
        if (!requirements) continue

        const isUnlocked = await prisma.userAchievement.findFirst({
          where: { userId, achievementId: achievement.id, isUnlocked: true }
        })
        if (isUnlocked) continue

        let shouldUnlock = false
        let progress = 0

        // Achievement: Complete N lessons
        if (requirements.type === 'complete_lessons') {
          const completedLessons = await prisma.userProgress.count({
            where: { userId, completedAt: { not: null } }
          })
          progress = Math.min((completedLessons / requirements.count) * 100, 100)
          shouldUnlock = completedLessons >= requirements.count
        }

        // Achievement: Complete first course
        if (requirements.type === 'complete_first_course') {
          const completedCourses = await prisma.enrollment.count({
            where: { userId, completedAt: { not: null } }
          })
          progress = completedCourses > 0 ? 100 : 0
          shouldUnlock = completedCourses >= 1
        }

        // Achievement: Complete N courses
        if (requirements.type === 'complete_courses') {
          const completedCourses = await prisma.enrollment.count({
            where: { userId, completedAt: { not: null } }
          })
          progress = Math.min((completedCourses / requirements.count) * 100, 100)
          shouldUnlock = completedCourses >= requirements.count
        }

        // Update progress or unlock
        if (shouldUnlock) {
          await prisma.userAchievement.upsert({
            where: {
              userId_achievementId: { userId, achievementId: achievement.id }
            },
            update: { isUnlocked: true, unlockedAt: new Date(), progress: 100 },
            create: {
              userId,
              achievementId: achievement.id,
              isUnlocked: true,
              unlockedAt: new Date(),
              progress: 100
            }
          })
          logger.info('Achievement unlocked', { userId, achievement: achievement.name })
        } else {
          await prisma.userAchievement.upsert({
            where: {
              userId_achievementId: { userId, achievementId: achievement.id }
            },
            update: { progress },
            create: { userId, achievementId: achievement.id, progress }
          })
        }
      }
    } catch (error) {
      logger.error('Error checking course achievements', { userId, error })
    }
  }

  /**
   * Check and unlock achievements after simulation completion
   */
  static async checkSimulationAchievements(userId: string, simulationType: string, score: number) {
    try {
      const achievements = await prisma.achievement.findMany({
        where: {
          isActive: true,
          category: { in: ['SIMULATION', 'ALL'] }
        }
      })

      for (const achievement of achievements) {
        const requirements = achievement.requirements as any
        if (!requirements) continue

        const isUnlocked = await prisma.userAchievement.findFirst({
          where: { userId, achievementId: achievement.id, isUnlocked: true }
        })
        if (isUnlocked) continue

        let shouldUnlock = false
        let progress = 0

        // Achievement: Complete first simulation
        if (requirements.type === 'complete_first_simulation') {
          const completedSims = await prisma.simulation.count({
            where: { userId, completedAt: { not: null } }
          })
          progress = completedSims > 0 ? 100 : 0
          shouldUnlock = completedSims >= 1
        }

        // Achievement: Complete N simulations
        if (requirements.type === 'complete_simulations') {
          const completedSims = await prisma.simulation.count({
            where: { userId, completedAt: { not: null } }
          })
          progress = Math.min((completedSims / requirements.count) * 100, 100)
          shouldUnlock = completedSims >= requirements.count
        }

        // Achievement: High simulation score
        if (requirements.type === 'simulation_score') {
          const highScores = await prisma.simulation.count({
            where: { userId, percentage: { gte: requirements.threshold } }
          })
          progress = score >= requirements.threshold ? 100 : (score / requirements.threshold) * 100
          shouldUnlock = score >= requirements.threshold
        }

        // Update progress or unlock
        if (shouldUnlock) {
          await prisma.userAchievement.upsert({
            where: {
              userId_achievementId: { userId, achievementId: achievement.id }
            },
            update: { isUnlocked: true, unlockedAt: new Date(), progress: 100 },
            create: {
              userId,
              achievementId: achievement.id,
              isUnlocked: true,
              unlockedAt: new Date(),
              progress: 100
            }
          })
          logger.info('Achievement unlocked', { userId, achievement: achievement.name })
        } else {
          await prisma.userAchievement.upsert({
            where: {
              userId_achievementId: { userId, achievementId: achievement.id }
            },
            update: { progress },
            create: { userId, achievementId: achievement.id, progress }
          })
        }
      }
    } catch (error) {
      logger.error('Error checking simulation achievements', { userId, error })
    }
  }

  /**
   * Check and unlock achievements after streak milestone
   */
  static async checkStreakAchievements(userId: string, streakDays: number) {
    try {
      const achievements = await prisma.achievement.findMany({
        where: {
          isActive: true,
          category: { in: ['STREAK', 'ALL'] }
        }
      })

      for (const achievement of achievements) {
        const requirements = achievement.requirements as any
        if (!requirements) continue

        const isUnlocked = await prisma.userAchievement.findFirst({
          where: { userId, achievementId: achievement.id, isUnlocked: true }
        })
        if (isUnlocked) continue

        let shouldUnlock = false
        let progress = 0

        // Achievement: N-day streak
        if (requirements.type === 'streak_days') {
          progress = Math.min((streakDays / requirements.days) * 100, 100)
          shouldUnlock = streakDays >= requirements.days
        }

        // Update progress or unlock
        if (shouldUnlock) {
          await prisma.userAchievement.upsert({
            where: {
              userId_achievementId: { userId, achievementId: achievement.id }
            },
            update: { isUnlocked: true, unlockedAt: new Date(), progress: 100 },
            create: {
              userId,
              achievementId: achievement.id,
              isUnlocked: true,
              unlockedAt: new Date(),
              progress: 100
            }
          })
          logger.info('Achievement unlocked', { userId, achievement: achievement.name })
        } else {
          await prisma.userAchievement.upsert({
            where: {
              userId_achievementId: { userId, achievementId: achievement.id }
            },
            update: { progress },
            create: { userId, achievementId: achievement.id, progress }
          })
        }
      }
    } catch (error) {
      logger.error('Error checking streak achievements', { userId, error })
    }
  }

  /**
   * Check and unlock achievements after live session attendance
   */
  static async checkLiveSessionAchievements(userId: string) {
    try {
      const achievements = await prisma.achievement.findMany({
        where: {
          isActive: true,
          category: { in: ['LIVE_SESSION', 'ALL'] }
        }
      })

      for (const achievement of achievements) {
        const requirements = achievement.requirements as any
        if (!requirements) continue

        const isUnlocked = await prisma.userAchievement.findFirst({
          where: { userId, achievementId: achievement.id, isUnlocked: true }
        })
        if (isUnlocked) continue

        let shouldUnlock = false
        let progress = 0

        // Achievement: Attend first live session
        if (requirements.type === 'attend_first_live') {
          const attendedSessions = await prisma.liveSessionParticipant.count({
            where: { userId }
          })
          progress = attendedSessions > 0 ? 100 : 0
          shouldUnlock = attendedSessions >= 1
        }

        // Achievement: Attend N live sessions
        if (requirements.type === 'attend_live_sessions') {
          const attendedSessions = await prisma.liveSessionParticipant.count({
            where: { userId }
          })
          progress = Math.min((attendedSessions / requirements.count) * 100, 100)
          shouldUnlock = attendedSessions >= requirements.count
        }

        // Update progress or unlock
        if (shouldUnlock) {
          await prisma.userAchievement.upsert({
            where: {
              userId_achievementId: { userId, achievementId: achievement.id }
            },
            update: { isUnlocked: true, unlockedAt: new Date(), progress: 100 },
            create: {
              userId,
              achievementId: achievement.id,
              isUnlocked: true,
              unlockedAt: new Date(),
              progress: 100
            }
          })
          logger.info('Achievement unlocked', { userId, achievement: achievement.name })
        } else {
          await prisma.userAchievement.upsert({
            where: {
              userId_achievementId: { userId, achievementId: achievement.id }
            },
            update: { progress },
            create: { userId, achievementId: achievement.id, progress }
          })
        }
      }
    } catch (error) {
      logger.error('Error checking live session achievements', { userId, error })
    }
  }

  /**
   * Helper to get user statistics
   */
  private static async getUserStats(userId: string) {
    const stats = await prisma.userStatistics.findUnique({
      where: { userId }
    })
    return stats || { testsCompleted: 0, lessonsCompleted: 0, coursesCompleted: 0, simulationsUsed: 0 }
  }
}
