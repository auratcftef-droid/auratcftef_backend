import { prisma } from '@infrastructure/prisma/connection';
import { logger } from '@shared/utils/logger';

export interface StartSessionInput {
  userId: string;
  activityType: string;
  activityId?: string;
  activityName: string;
}

export interface EndSessionInput {
  sessionId: string;
  userId: string;
}

export class StudyTrackingService {
  /**
   * Start a new study session
   */
  static async startSession(input: StartSessionInput) {
    try {
      const session = await prisma.studySession.create({
        data: {
          userId: input.userId,
          activityType: input.activityType,
          activityId: input.activityId,
          activityName: input.activityName,
          startedAt: new Date(),
          durationMinutes: 0
        }
      });

      logger.info('Study session started', {
        sessionId: session.id,
        userId: input.userId,
        activityType: input.activityType,
        activityName: input.activityName
      });

      return {
        success: true,
        data: { session },
        message: 'Study session started'
      };
    } catch (error) {
      logger.error('Failed to start study session', { error, input });
      return {
        success: false,
        error: { message: 'Failed to start study session', code: 'START_SESSION_ERROR' }
      };
    }
  }

  /**
   * End a study session and calculate duration
   */
  static async endSession(input: EndSessionInput) {
    try {
      const session = await prisma.studySession.findFirst({
        where: {
          id: input.sessionId,
          userId: input.userId
        }
      });

      if (!session) {
        return {
          success: false,
          error: { message: 'Session not found', code: 'SESSION_NOT_FOUND' }
        };
      }

      if (session.endedAt) {
        return {
          success: false,
          error: { message: 'Session already ended', code: 'SESSION_ALREADY_ENDED' }
        };
      }

      const endedAt = new Date();
      const durationMs = endedAt.getTime() - new Date(session.startedAt).getTime();
      const durationMinutes = Math.round(durationMs / (1000 * 60));

      // Update the session
      const updatedSession = await prisma.studySession.update({
        where: { id: input.sessionId },
        data: {
          endedAt,
          durationMinutes: Math.max(1, durationMinutes) // Minimum 1 minute
        }
      });

      // Update daily activity
      await this.updateDailyActivity(input.userId, endedAt, Math.max(1, durationMinutes));

      logger.info('Study session ended', {
        sessionId: session.id,
        userId: input.userId,
        durationMinutes
      });

      return {
        success: true,
        data: { session: updatedSession },
        message: 'Study session ended'
      };
    } catch (error) {
      logger.error('Failed to end study session', { error, input });
      return {
        success: false,
        error: { message: 'Failed to end study session', code: 'END_SESSION_ERROR' }
      };
    }
  }

  /**
   * Record daily activity for any study action (test, lesson, live session, etc.)
   * This is the PUBLIC method that other services should call
   */
  static async recordDailyActivity(userId: string, durationMinutes: number = 15, date: Date = new Date()) {
    return this.updateDailyActivity(userId, date, durationMinutes);
  }

  /**
   * Update or create daily activity record (private implementation)
   */
  private static async updateDailyActivity(userId: string, date: Date, durationMinutes: number) {
    try {
      const dateOnly = new Date(date.toISOString().split('T')[0]);

      const existing = await prisma.dailyActivity.findUnique({
        where: {
          userId_date: {
            userId,
            date: dateOnly
          }
        }
      });

      if (existing) {
        await prisma.dailyActivity.update({
          where: { id: existing.id },
          data: {
            totalMinutes: existing.totalMinutes + durationMinutes,
            sessionCount: existing.sessionCount + 1
          }
        });
      } else {
        await prisma.dailyActivity.create({
          data: {
            userId,
            date: dateOnly,
            totalMinutes: durationMinutes,
            sessionCount: 1
          }
        });
      }
    } catch (error) {
      logger.error('Failed to update daily activity', { error, userId, date, durationMinutes });
    }
  }

  /**
   * Get user's current streak (consecutive days with activity)
   */
  static async getCurrentStreak(userId: string): Promise<number> {
    try {
      // Get all daily activities ordered by date desc
      const activities = await prisma.dailyActivity.findMany({
        where: { userId },
        orderBy: { date: 'desc' },
        select: { date: true }
      });

      if (activities.length === 0) {
        return 0;
      }

      const today = new Date();
      today.setHours(0, 0, 0, 0);

      // Check if user was active today or yesterday (streak could still be valid)
      const mostRecent = new Date(activities[0].date);
      mostRecent.setHours(0, 0, 0, 0);

      const diffDays = Math.floor((today.getTime() - mostRecent.getTime()) / (1000 * 60 * 60 * 24));

      // If last activity was more than 1 day ago, streak is broken
      if (diffDays > 1) {
        return 0;
      }

      // Count consecutive days
      let streak = 1;
      for (let i = 1; i < activities.length; i++) {
        const current = new Date(activities[i - 1].date);
        const next = new Date(activities[i].date);
        current.setHours(0, 0, 0, 0);
        next.setHours(0, 0, 0, 0);

        const dayDiff = Math.floor((current.getTime() - next.getTime()) / (1000 * 60 * 60 * 24));

        if (dayDiff === 1) {
          streak++;
        } else {
          break;
        }
      }

      return streak;
    } catch (error) {
      logger.error('Failed to calculate streak', { error, userId });
      return 0;
    }
  }

  /**
   * Get total study time for a user (all time)
   */
  static async getTotalStudyTime(userId: string): Promise<string> {
    try {
      const result = await prisma.studySession.aggregate({
        where: {
          userId,
          endedAt: { not: null }
        },
        _sum: {
          durationMinutes: true
        }
      });

      const totalMinutes = result._sum.durationMinutes || 0;

      // Convert to hours and minutes
      const hours = Math.floor(totalMinutes / 60);
      const minutes = totalMinutes % 60;

      if (hours > 0) {
        return `${hours}h ${minutes}m`;
      } else {
        return `${minutes}m`;
      }
    } catch (error) {
      logger.error('Failed to calculate total study time', { error, userId });
      return "0h 0m";
    }
  }

  /**
   * Get total study time for today
   */
  static async getTodayStudyTime(userId: string): Promise<number> {
    try {
      const today = new Date();
      today.setHours(0, 0, 0, 0);

      const activity = await prisma.dailyActivity.findUnique({
        where: {
          userId_date: {
            userId,
            date: today
          }
        }
      });

      return activity?.totalMinutes || 0;
    } catch (error) {
      logger.error('Failed to get today study time', { error, userId });
      return 0;
    }
  }

  /**
   * Get user's study stats summary
   */
  static async getUserStudyStats(userId: string) {
    try {
      const [streak, totalStudyTime, todayMinutes, sessionCount] = await Promise.all([
        this.getCurrentStreak(userId),
        this.getTotalStudyTime(userId),
        this.getTodayStudyTime(userId),
        prisma.studySession.count({
          where: { userId, endedAt: { not: null } }
        })
      ]);

      // Get recent sessions (last 7 days)
      const sevenDaysAgo = new Date();
      sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

      const recentSessions = await prisma.studySession.findMany({
        where: {
          userId,
          startedAt: { gte: sevenDaysAgo }
        },
        orderBy: { startedAt: 'desc' },
        take: 10,
        select: {
          id: true,
          activityType: true,
          activityName: true,
          startedAt: true,
          endedAt: true,
          durationMinutes: true
        }
      });

      return {
        success: true,
        data: {
          streak,
          totalStudyTime,
          todayMinutes,
          totalSessions: sessionCount,
          recentSessions
        },
        message: 'Study stats retrieved successfully'
      };
    } catch (error) {
      logger.error('Failed to get user study stats', { error, userId });
      return {
        success: false,
        error: { message: 'Failed to get study stats', code: 'GET_STATS_ERROR' }
      };
    }
  }
}
