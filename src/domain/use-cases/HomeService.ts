import { prisma } from '@infrastructure/prisma/connection'
import { logger } from '@shared/utils/logger'
import { AIService } from './AiService'
import { UsageTracker } from './subscriptions/UsageTracker'
import { cacheService } from './CacheService'
import { pusher } from './PusherService'
// Updated for timeRemaining support

export interface LearningProfile {
  overallLevel: string
  testsTaken: number
  strongAreas: Array<{
    category: string
    score: number
    trend: 'up' | 'down' | 'stable'
    testsCount: number
  }>
  weakAreas: Array<{
    category: string
    score: number
    trend: 'up' | 'down' | 'stable'
    testsCount: number
    priority: 'high' | 'medium'
  }>
  moderateAreas: Array<{
    category: string
    score: number
    trend: 'up' | 'down' | 'stable'
    testsCount: number
  }>
  aiRecommendations: Array<{
    title: string
    description: string
    actionType: string
    targetCategory: string
    estimatedTime: string
    priority: string
    reasoning: string
  }>
  focusArea: string
  encouragement: string
  lastActivityDate: string | null
  studyTimeTotal: string
}

export interface DashboardData {
  user: {
    id: string
    firstName: string
    lastName: string
    email: string
    role: string
    subscriptionTier: string
    profileImage?: string
    createdAt: string
    totalXP: number
    weeklyXP: number
    monthlyXP: number
  }
  analytics: {
    weeklyProgress: number
    improvementRate: number
    studyStreak: number
    completedTests: number
    averageScore: number
    timeStudied: string
    weakAreas: string[]
    strongAreas: string[]
    nextRecommendations: any[]
  }
  studySession: {
    isActive: boolean
    startedAt?: string
    currentDuration: number
    dailyGoal: number
    progress: number
  }
  daysOnPlatform: number
  regionalTime: {
    time: string
    date: string
    timezone: string
  }
  learningProfile: LearningProfile | null
  subscriptionUsage: any | null
}

export interface AIMessages {
  greeting: string
  motivation: string
  weather: string
}

export interface StudySessionData {
  isActive: boolean
  isPaused: boolean
  startedAt?: string
  currentDuration: number
  dailyGoal: number
  progress: number
  totalTimeToday: number
  timeRemaining?: number
}

export class HomeService {
  // Get comprehensive dashboard data - OPTIMIZED
  static async getDashboardData(userId: string): Promise<DashboardData> {
    try {
      const cacheKey = `dashboard:user:${userId}`
      const cached = await cacheService.get<DashboardData>(cacheKey)
      if (cached) {
        return cached
      }

      // Get user data with minimal fields
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          role: true,
          subscriptionTier: true,
          profileImage: true,
          createdAt: true,
          country: true, // Include country for timezone
          totalXP: true,
          weeklyXP: true,
          monthlyXP: true
        }
      })

      if (!user) {
        throw new Error('User not found')
      }

      // Get essential data in parallel with minimal queries
      const [analytics, studySession, daysOnPlatform, regionalTime, subscriptionUsage] = await Promise.all([
        this.getAnalyticsDataOptimized(userId),
        this.getStudySessionDataOptimized(userId),
        this.getDaysOnPlatform(userId),
        this.getRegionalTimeDataOptimized(user?.country || 'Canada'),
        UsageTracker.getUsageSummary(userId).catch((err: any) => {
          logger.error('Failed to get subscription usage for dashboard', { userId, error: err.message })
          return null
        })
      ])

      const result: DashboardData = {
        user: {
          ...user,
          createdAt: user.createdAt.toISOString()
        },
        analytics,
        studySession,
        daysOnPlatform,
        regionalTime,
        learningProfile: analytics.learningProfile,
        subscriptionUsage
      }

      await cacheService.set(cacheKey, result, 30_000) // Cache for 30 seconds
      return result
    } catch (error) {
      logger.error('Error getting dashboard data:', error)
      throw error
    }
  }

  // Get AI-generated messages
  static async getAIMessages(userId: string): Promise<AIMessages> {
    try {
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { firstName: true, lastName: true, country: true }
      })

      if (!user) {
        throw new Error('User not found')
      }

      // Generate AI messages
      const greeting = await AIService.generateGreeting(user.firstName, user.lastName)
      const motivation = await AIService.generateMotivation(user.firstName)
      const weather = await AIService.generateWeatherMessage(user.country || 'Canada')

      return {
        greeting,
        motivation,
        weather
      }
    } catch (error) {
      logger.error('Error getting AI messages:', error)
      // Return fallback messages if AI service fails
      return {
        greeting: `Bonjour Apprenant!`,
        motivation: 'Chaque mot appris vous rapproche de vos rêves.',
        weather: 'Bonne journée pour apprendre le français!'
      }
    }
  }

  // Get study session data - OPTIMIZED VERSION
  static async getStudySessionDataOptimized(userId: string): Promise<StudySessionData> {
    try {
      const today = new Date()
      today.setHours(0, 0, 0, 0)

      const sessions = await prisma.simulation.findMany({
        where: {
          userId,
          startedAt: { gte: today }
        },
        select: {
          startedAt: true,
          completedAt: true,
          pausedAt: true,
          totalPausedTime: true,
          timeRemaining: true
        },
        orderBy: { startedAt: 'desc' }
      })

      const totalTimeToday = sessions.reduce((total, session) => {
        if (session.completedAt && session.startedAt) {
          const raw = session.completedAt.getTime() - session.startedAt.getTime()
          const paused = session.totalPausedTime || 0
          return total + Math.max(0, raw - paused)
        }
        return total
      }, 0)

      const activeSession = sessions.find(session => !session.completedAt)
      const isPaused = activeSession?.pausedAt !== null && activeSession?.pausedAt !== undefined
      const dailyGoal = 15 * 60 * 1000

      let currentDuration = 0
      if (activeSession && activeSession.startedAt) {
        const pausedTime = activeSession.totalPausedTime || 0
        if (isPaused && activeSession.pausedAt) {
          currentDuration = activeSession.pausedAt.getTime() - activeSession.startedAt.getTime() - pausedTime
        } else {
          currentDuration = Date.now() - activeSession.startedAt.getTime() - pausedTime
        }
      }

      return {
        isActive: !!activeSession,
        isPaused,
        startedAt: activeSession?.startedAt.toISOString(),
        currentDuration: Math.max(0, currentDuration),
        dailyGoal,
        progress: Math.min((totalTimeToday / dailyGoal) * 100, 100),
        totalTimeToday,
        timeRemaining: activeSession?.timeRemaining || 900
      }
    } catch (error) {
      logger.error('Error getting study session data:', error)
      return {
        isActive: false,
        isPaused: false,
        currentDuration: 0,
        dailyGoal: 15 * 60 * 1000,
        progress: 0,
        totalTimeToday: 0,
        timeRemaining: 900
      }
    }
  }

  // Get study session data - ORIGINAL
  static async getStudySessionData(userId: string): Promise<StudySessionData> {
    try {
      const today = new Date()
      today.setHours(0, 0, 0, 0)

      const sessions = await prisma.simulation.findMany({
        where: {
          userId,
          startedAt: { gte: today }
        },
        orderBy: { startedAt: 'desc' }
      })

      const totalTimeToday = sessions.reduce((total, session) => {
        if (session.completedAt && session.startedAt) {
          const raw = session.completedAt.getTime() - session.startedAt.getTime()
          const paused = session.totalPausedTime || 0
          return total + Math.max(0, raw - paused)
        }
        return total
      }, 0)

      const activeSession = sessions.find(session => !session.completedAt)
      const isPaused = activeSession?.pausedAt !== null && activeSession?.pausedAt !== undefined
      const dailyGoal = 15 * 60 * 1000

      let currentDuration = 0
      if (activeSession && activeSession.startedAt) {
        const pausedTime = activeSession.totalPausedTime || 0
        if (isPaused && activeSession.pausedAt) {
          currentDuration = activeSession.pausedAt.getTime() - activeSession.startedAt.getTime() - pausedTime
        } else {
          currentDuration = Date.now() - activeSession.startedAt.getTime() - pausedTime
        }
      }

      return {
        isActive: !!activeSession,
        isPaused,
        startedAt: activeSession?.startedAt.toISOString(),
        currentDuration: Math.max(0, currentDuration),
        dailyGoal,
        progress: Math.min((totalTimeToday / dailyGoal) * 100, 100),
        totalTimeToday,
        timeRemaining: activeSession?.timeRemaining || 900
      }
    } catch (error) {
      logger.error('Error getting study session data:', error)
      throw error
    }
  }

  // Start study session
  static async startStudySession(userId: string, timeRemaining?: number) {
    try {
      const activeSession = await prisma.simulation.findFirst({
        where: {
          userId,
          completedAt: null
        }
      })

      if (activeSession) {
        // If paused, clear pause and resume
        if (activeSession.pausedAt) {
          const pausedDuration = Date.now() - activeSession.pausedAt.getTime()
          await prisma.simulation.update({
            where: { id: activeSession.id },
            data: {
              pausedAt: null,
              totalPausedTime: { increment: pausedDuration }
            }
          })
        }
        return await this.getStudySessionData(userId)
      }

      // Create new study session with target time
      await prisma.simulation.create({
        data: {
          userId,
          type: 'study',
          level: 'A1',
          status: 'IN_PROGRESS',
          questions: '{}',
          answers: '{}',
          timeRemaining: timeRemaining || 900,
          maxScore: 100,
          startedAt: new Date()
        }
      })

      await cacheService.delete(`dashboard:user:${userId}`)

      // Emit Pusher event for real-time dashboard update
      pusher.trigger(`private-${userId}`, 'study-session-updated', {
        userId,
        timestamp: new Date().toISOString()
      }).catch(() => {})

      return await this.getStudySessionData(userId)
    } catch (error) {
      logger.error('Error starting study session:', error)
      throw error
    }
  }

  // Pause study session
  static async pauseStudySession(userId: string) {
    try {
      const activeSession = await prisma.simulation.findFirst({
        where: {
          userId,
          completedAt: null
        }
      })

      if (!activeSession) {
        return await this.getStudySessionData(userId)
      }

      await prisma.simulation.update({
        where: { id: activeSession.id },
        data: {
          pausedAt: new Date(),
          status: 'PAUSED'
        }
      })

      await cacheService.delete(`dashboard:user:${userId}`)

      // Emit Pusher event for real-time dashboard update
      pusher.trigger(`private-${userId}`, 'study-session-updated', {
        userId,
        timestamp: new Date().toISOString()
      }).catch(() => {})

      return await this.getStudySessionData(userId)
    } catch (error) {
      logger.error('Error pausing study session:', error)
      throw error
    }
  }

  // Resume study session
  static async resumeStudySession(userId: string) {
    try {
      const activeSession = await prisma.simulation.findFirst({
        where: {
          userId,
          completedAt: null
        }
      })

      if (!activeSession || !activeSession.pausedAt) {
        return await this.getStudySessionData(userId)
      }

      const pausedDuration = Date.now() - activeSession.pausedAt.getTime()

      await prisma.simulation.update({
        where: { id: activeSession.id },
        data: {
          pausedAt: null,
          status: 'IN_PROGRESS',
          totalPausedTime: { increment: pausedDuration }
        }
      })

      await cacheService.delete(`dashboard:user:${userId}`)

      // Emit Pusher event for real-time dashboard update
      pusher.trigger(`private-${userId}`, 'study-session-updated', {
        userId,
        timestamp: new Date().toISOString()
      }).catch(() => {})

      return await this.getStudySessionData(userId)
    } catch (error) {
      logger.error('Error resuming study session:', error)
      throw error
    }
  }

  // Complete (finish) study session
  static async completeStudySession(userId: string) {
    try {
      const activeSession = await prisma.simulation.findFirst({
        where: {
          userId,
          completedAt: null
        }
      })

      if (!activeSession) {
        return await this.getStudySessionData(userId)
      }

      let extraPausedTime = 0
      if (activeSession.pausedAt) {
        extraPausedTime = Date.now() - activeSession.pausedAt.getTime()
      }

      await prisma.simulation.update({
        where: { id: activeSession.id },
        data: {
          completedAt: new Date(),
          status: 'COMPLETED',
          pausedAt: null,
          totalPausedTime: { increment: extraPausedTime }
        }
      })

      await cacheService.delete(`dashboard:user:${userId}`)

      // Emit Pusher event for real-time dashboard update
      pusher.trigger(`private-${userId}`, 'study-session-updated', {
        userId,
        timestamp: new Date().toISOString()
      }).catch(() => {})

      return await this.getStudySessionData(userId)
    } catch (error) {
      logger.error('Error completing study session:', error)
      throw error
    }
  }

  // Reset study session - marks current as completed so user can start fresh
  static async resetStudySession(userId: string) {
    try {
      const activeSession = await prisma.simulation.findFirst({
        where: {
          userId,
          completedAt: null
        }
      })

      if (activeSession) {
        let extraPausedTime = 0
        if (activeSession.pausedAt) {
          extraPausedTime = Date.now() - activeSession.pausedAt.getTime()
        }

        await prisma.simulation.update({
          where: { id: activeSession.id },
          data: {
            completedAt: new Date(),
            status: 'COMPLETED',
            pausedAt: null,
            totalPausedTime: { increment: extraPausedTime }
          }
        })
      }

      await cacheService.delete(`dashboard:user:${userId}`)

      // Emit Pusher event for real-time dashboard update
      pusher.trigger(`private-${userId}`, 'study-session-updated', {
        userId,
        timestamp: new Date().toISOString()
      }).catch(() => {})

      return await this.getStudySessionData(userId)
    } catch (error) {
      logger.error('Error resetting study session:', error)
      throw error
    }
  }

  // Get study session history grouped by day
  static async getStudySessionHistory(userId: string) {
    try {
      const sessions = await prisma.simulation.findMany({
        where: {
          userId,
          type: 'study',
          completedAt: { not: null }
        },
        select: {
          startedAt: true,
          completedAt: true,
          totalPausedTime: true
        },
        orderBy: { startedAt: 'desc' }
      })

      // Group by date
      const historyMap: Record<string, { date: string; totalTime: number; sessionsCount: number }> = {}

      sessions.forEach((session) => {
        if (!session.startedAt || !session.completedAt) return
        const dateKey = session.startedAt.toISOString().split('T')[0]
        const rawDuration = session.completedAt.getTime() - session.startedAt.getTime()
        const pausedTime = session.totalPausedTime || 0
        const duration = Math.max(0, rawDuration - pausedTime)

        if (!historyMap[dateKey]) {
          historyMap[dateKey] = { date: dateKey, totalTime: 0, sessionsCount: 0 }
        }
        historyMap[dateKey].totalTime += duration
        historyMap[dateKey].sessionsCount += 1
      })

      const history = Object.values(historyMap).map((day) => ({
        ...day,
        totalTimeMinutes: Math.round(day.totalTime / (1000 * 60))
      }))

      return history
    } catch (error) {
      logger.error('Error getting study session history:', error)
      return []
    }
  }

  // Get days on platform
  static async getDaysOnPlatform(userId: string): Promise<number> {
    try {
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { createdAt: true }
      })

      if (!user) {
        return 0
      }

      const now = new Date()
      const diffTime = now.getTime() - user.createdAt.getTime()
      const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24))

      return Math.max(1, diffDays) // At least 1 day
    } catch (error) {
      logger.error('Error getting days on platform:', error)
      return 1
    }
  }

  // Get regional time - OPTIMIZED VERSION
  static async getRegionalTimeDataOptimized(country: string) {
    try {
      const timezone = this.getTimezoneFromCountry(country)
      const now = new Date()

      return {
        time: now.toLocaleTimeString('fr-FR', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          timeZone: timezone
        }),
        date: now.toLocaleDateString('fr-FR', {
          weekday: 'long',
          year: 'numeric',
          month: 'long',
          day: 'numeric',
          timeZone: timezone
        }),
        timezone
      }
    } catch (error) {
      logger.error('Error getting regional time:', error)
      const now = new Date()
      return {
        time: now.toLocaleTimeString('fr-FR', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit'
        }),
        date: now.toLocaleDateString('fr-FR', {
          weekday: 'long',
          year: 'numeric',
          month: 'long',
          day: 'numeric'
        }),
        timezone: 'America/Toronto'
      }
    }
  }

  // Get regional time - ORIGINAL
  static async getRegionalTimeData(userId: string) {
    try {
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { country: true }
      })

      // Default to Canada if no country specified
      const timezone = this.getTimezoneFromCountry(user?.country || 'Canada')
      const now = new Date()

      const regionalTime = new Date(now.toLocaleString("en-US", { timeZone: timezone }))

      return {
        time: regionalTime.toLocaleTimeString('fr-FR', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit'
        }),
        date: regionalTime.toLocaleDateString('fr-FR', {
          weekday: 'long',
          year: 'numeric',
          month: 'long',
          day: 'numeric'
        }),
        timezone
      }
    } catch (error) {
      logger.error('Error getting regional time:', error)
      const now = new Date()
      return {
        time: now.toLocaleTimeString('fr-FR', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit'
        }),
        date: now.toLocaleDateString('fr-FR', {
          weekday: 'long',
          year: 'numeric',
          month: 'long',
          day: 'numeric'
        }),
        timezone: 'America/Toronto'
      }
    }
  }

  // Get analytics data - OPTIMIZED VERSION
  private static async getAnalyticsDataOptimized(userId: string) {
    try {
      // Single query to get test results and sessions
      const [testResults, weeklyStudySessions, allSimulations, weeklyTestAttempts] = await Promise.all([
        prisma.testAttempt.findMany({
          where: {
            userId,
            status: 'COMPLETED'
          },
          include: {
            test: {
              select: { category: true, type: true }
            }
          },
          orderBy: { completedAt: 'desc' },
          take: 50
        }),
        prisma.simulation.findMany({
          where: {
            userId,
            type: 'study',
            startedAt: {
              gte: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) // Last 7 days
            }
          },
          select: {
            startedAt: true,
            completedAt: true
          }
        }),
        prisma.simulation.findMany({
          where: {
            userId,
            type: 'study',
            completedAt: { not: null }
          },
          select: {
            startedAt: true,
            completedAt: true
          },
          orderBy: { startedAt: 'desc' },
          take: 100
        }),
        prisma.testAttempt.findMany({
          where: {
            userId,
            status: 'COMPLETED',
            completedAt: {
              gte: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) // Last 7 days
            }
          },
          select: {
            startedAt: true,
            completedAt: true
          }
        })
      ])

      // Real Analytics Calculations
      const completedTests = testResults.length
      const averageScore = testResults.length > 0
        ? Math.round(testResults.reduce((sum, result) => sum + (result.score || 0), 0) / testResults.length)
        : 0

      const sessionTime = weeklyStudySessions.reduce((total, session) => {
        if (session.completedAt && session.startedAt) {
          return total + (session.completedAt.getTime() - session.startedAt.getTime())
        }
        return total
      }, 0)

      const testTime = weeklyTestAttempts.reduce((total, attempt) => {
        if (attempt.completedAt && attempt.startedAt) {
          return total + (attempt.completedAt.getTime() - attempt.startedAt.getTime())
        }
        return total
      }, 0)

      const totalStudyTime = sessionTime + testTime

      const timeStudied = this.formatDuration(totalStudyTime)
      const weeklyProgress = Math.min(Math.round((totalStudyTime / (7 * 15 * 60 * 1000)) * 100), 100)

      // Calculate real study streak
      const studyStreak = await this.calculateStudyStreak(userId)

      // Calculate real improvement rate (compare first test with latest)
      let improvementRate = 0
      if (testResults.length >= 2) {
        const latestScore = testResults[0].score || 0
        const earliestScore = testResults[testResults.length - 1].score || 0
        if (earliestScore > 0) {
          improvementRate = Math.round(((latestScore - earliestScore) / earliestScore) * 100)
        }
      }

      // Compute learning profile from test data
      const learningProfile = await this.computeLearningProfile(userId, testResults, allSimulations, averageScore)

      // Legacy compatibility: derive simple string arrays from profile
      const strongAreas = learningProfile ? learningProfile.strongAreas.map(a => a.category) : []
      const weakAreas = learningProfile ? learningProfile.weakAreas.map(a => a.category) : []

      // Map AI recommendations to legacy format
      const nextRecommendations = learningProfile
        ? learningProfile.aiRecommendations.map((rec, index) => ({
            id: `rec-${index}`,
            title: rec.title,
            type: rec.actionType,
            difficulty: learningProfile.overallLevel,
            time: rec.estimatedTime,
            description: rec.description
          }))
        : []

      return {
        weeklyProgress,
        improvementRate,
        studyStreak,
        completedTests,
        averageScore,
        timeStudied,
        weakAreas,
        strongAreas,
        nextRecommendations,
        learningProfile
      }
    } catch (error) {
      logger.error('Error getting analytics data:', error)
      return {
        weeklyProgress: 0,
        improvementRate: 0,
        studyStreak: 0,
        completedTests: 0,
        averageScore: 0,
        timeStudied: '0h 0m',
        weakAreas: [],
        strongAreas: [],
        nextRecommendations: [],
        learningProfile: null
      }
    }
  }

  // Compute student learning profile from test attempts
  private static async computeLearningProfile(userId: string, testResults: any[], allStudySessions: any[], averageScore: number) {
    if (testResults.length === 0) {
      return null
    }

    // Group by category and calculate averages
    const categoryData: Record<string, { scores: number[]; dates: Date[] }> = {}

    testResults.forEach((result) => {
      const category = result.test?.category || 'General'
      if (!categoryData[category]) {
        categoryData[category] = { scores: [], dates: [] }
      }
      categoryData[category].scores.push(result.score || 0)
      if (result.completedAt) {
        categoryData[category].dates.push(new Date(result.completedAt))
      }
    })

    // Calculate per-category stats
    const categoryStats = Object.entries(categoryData).map(([category, data]) => {
      const avg = data.scores.reduce((s, v) => s + v, 0) / data.scores.length
      // Trend: compare last 3 avg vs first 3 avg
      const lastScores = data.scores.slice(0, Math.min(3, data.scores.length))
      const firstScores = data.scores.slice(-Math.min(3, data.scores.length))
      const lastAvg = lastScores.reduce((s, v) => s + v, 0) / lastScores.length
      const firstAvg = firstScores.reduce((s, v) => s + v, 0) / firstScores.length
      const diff = lastAvg - firstAvg
      const trend: 'up' | 'down' | 'stable' = diff > 5 ? 'up' : diff < -5 ? 'down' : 'stable'

      return {
        category,
        score: Math.round(avg),
        trend,
        testsCount: data.scores.length
      }
    })

    // Sort by score
    categoryStats.sort((a, b) => b.score - a.score)

    const strongAreas = categoryStats.filter(c => c.score >= 70)
    const weakAreas = categoryStats.filter(c => c.score < 50).map(c => ({ ...c, priority: c.score < 35 ? 'high' as const : 'medium' as const }))
    const moderateAreas = categoryStats.filter(c => c.score >= 50 && c.score < 70)

    // Determine overall level from best assessment or average
    let overallLevel = 'B1'
    const levelAssessment = await prisma.levelAssessment.findFirst({
      where: { userId },
      orderBy: { createdAt: 'desc' }
    })
    if (levelAssessment?.determinedLevel) {
      overallLevel = levelAssessment.determinedLevel
    } else if (averageScore > 0) {
      // Infer level from average score
      if (averageScore >= 90) overallLevel = 'C2'
      else if (averageScore >= 80) overallLevel = 'C1'
      else if (averageScore >= 70) overallLevel = 'B2'
      else if (averageScore >= 60) overallLevel = 'B1'
      else if (averageScore >= 45) overallLevel = 'A2'
      else overallLevel = 'A1'
    }

    // Total study time
    const totalStudyMs = allStudySessions.reduce((total, session) => {
      if (session.completedAt && session.startedAt) {
        return total + (session.completedAt.getTime() - session.startedAt.getTime())
      }
      return total
    }, 0)

    // Last activity date
    const lastActivityDate = testResults.length > 0 && testResults[0].completedAt
      ? new Date(testResults[0].completedAt).toISOString()
      : null

    const profile: LearningProfile = {
      overallLevel,
      testsTaken: testResults.length,
      strongAreas,
      weakAreas,
      moderateAreas,
      aiRecommendations: [],
      focusArea: weakAreas.length > 0 ? weakAreas[0].category : 'General',
      encouragement: '',
      lastActivityDate,
      studyTimeTotal: this.formatDuration(totalStudyMs)
    }

    // Generate AI recommendations
    try {
      const aiRecs = await this.generateAIRecommendations(profile)
      profile.aiRecommendations = aiRecs.recommendations
      profile.encouragement = aiRecs.encouragement
    } catch (err: any) {
      logger.error('AI recommendation generation failed, using fallback', { userId, error: err.message })
      profile.aiRecommendations = this.fallbackRecommendations(profile)
      profile.encouragement = this.fallbackEncouragement(profile)
    }

    return profile
  }

  // Generate AI-powered personalized recommendations
  private static async generateAIRecommendations(profile: LearningProfile): Promise<any> {
    const prompt = `Vous etes un coach d'apprentissage francais expert. Analysez ce profil eleve et generez des recommandations PERSONNALISEES et ACTIONNABLES.

PROFIL ELEVE:
- Niveau global: ${profile.overallLevel}
- Tests completes: ${profile.testsTaken}
- Temps d'etude total: ${profile.studyTimeTotal}

PERFORMANCES PAR CATEGORIE:
${profile.strongAreas.map(c => `- ${c.category}: ${c.score}% (${c.testsCount} tests, tendance: ${c.trend})`).join('\n')}
${profile.weakAreas.map(c => `- ${c.category}: ${c.score}% (${c.testsCount} tests, tendance: ${c.trend})`).join('\n')}
${profile.moderateAreas.map(c => `- ${c.category}: ${c.score}% (${c.testsCount} tests, tendance: ${c.trend})`).join('\n')}

FORCES: ${profile.strongAreas.map(a => a.category).join(', ') || 'Aucune encore'}
FAIBLESSES: ${profile.weakAreas.map(a => a.category).join(', ') || 'Aucune'}

INSTRUCTIONS:
1. Generez 3 recommandations MAXIMUM
2. Chaque recommandation doit etre SPECIFIQUE (pas de "pratiquez plus")
3. Pour chaque faiblesse, proposez une action concrete avec ressource
4. Une recommandation peut suggerer un cours, un test, ou une pratique
5. Incluez le temps estime pour chaque recommandation
6. Repondez UNIQUEMENT en JSON valide

REPONSE EN JSON:
{
  "recommendations": [
    {
      "title": "Titre court et motivant",
      "description": "Explication specifique de pourquoi et comment",
      "actionType": "course|test|practice|simulation|review",
      "targetCategory": "GRAMMAR|LISTENING|READING|WRITING|SPEAKING|VOCABULARY",
      "estimatedTime": "15-20 min",
      "priority": "high|medium|low",
      "reasoning": "Pourquoi cette reco pour cet eleve specifique"
    }
  ],
  "encouragement": "Message motivant personnalise base sur les forces"
}`

    const aiResponse = await AIService.generateContent(prompt)
    const cleaned = aiResponse.trim().replace(/^```json\n?/, '').replace(/```$/, '').trim()
    const parsed = JSON.parse(cleaned)

    return {
      recommendations: Array.isArray(parsed.recommendations) ? parsed.recommendations : [],
      encouragement: parsed.encouragement || 'Continuez vos efforts !'
    }
  }

  // Fallback recommendations when AI fails
  private static fallbackRecommendations(profile: LearningProfile): any[] {
    const recs: any[] = []

    if (profile.weakAreas.length > 0) {
      const weakest = profile.weakAreas.sort((a, b) => a.score - b.score)[0]
      recs.push({
        title: `Renforcez ${weakest.category}`,
        description: `Votre score de ${weakest.score}% en ${weakest.category} est en dessous de la moyenne. Concentrez-vous sur les exercices de cette categorie.`,
        actionType: 'practice',
        targetCategory: weakest.category,
        estimatedTime: '20-30 min',
        priority: 'high',
        reasoning: `Priorite sur la faiblesse la plus critique (${weakest.score}%)`
      })
    }

    if (profile.moderateAreas.length > 0) {
      const moderate = profile.moderateAreas[0]
      recs.push({
        title: `Consolidez ${moderate.category}`,
        description: `Vous progressez bien (${moderate.score}%). Quelques exercices supplementaires vous feront passer le cap des 70%.`,
        actionType: 'test',
        targetCategory: moderate.category,
        estimatedTime: '15-20 min',
        priority: 'medium',
        reasoning: `Zone de progression rapide vers les 70%`
      })
    }

    if (profile.strongAreas.length > 0) {
      const strong = profile.strongAreas[0]
      recs.push({
        title: `Maintenez ${strong.category}`,
        description: `Excellent score de ${strong.score}% ! Essayez un test de niveau superieur pour vous challenger.`,
        actionType: 'test',
        targetCategory: strong.category,
        estimatedTime: '25-30 min',
        priority: 'low',
        reasoning: `Consolider un point fort en augmentant la difficulte`
      })
    }

    return recs
  }

  private static fallbackEncouragement(profile: LearningProfile): string {
    if (profile.strongAreas.length > 0) {
      const best = profile.strongAreas[0]
      return `Votre progression en ${best.category} est remarquable (${best.score}%). Concentrez vos efforts sur ${profile.focusArea} pour atteindre un niveau equilibre.`
    }
    return 'Chaque test vous rapproche de vos objectifs. Continuez !'
  }

  // Get analytics data - ORIGINAL (kept for reference)
  private static async getAnalyticsData(userId: string) {
    try {
      // Get user's test attempts
      const testResults = await prisma.testAttempt.findMany({
        where: {
          userId,
          status: 'COMPLETED'
        },
        orderBy: { completedAt: 'desc' },
        take: 10
      })

      // Get study sessions from last 7 days
      const weekAgo = new Date()
      weekAgo.setDate(weekAgo.getDate() - 7)

      const weeklySessions = await prisma.simulation.findMany({
        where: {
          userId,
          startedAt: { gte: weekAgo }
        }
      })

      // Calculate analytics
      const completedTests = testResults.length
      const averageScore = testResults.length > 0
        ? testResults.reduce((sum, result) => sum + ((result.score / 100) * 100 || 0), 0) / testResults.length
        : 0

      const totalStudyTime = weeklySessions.reduce((total, session) => {
        if (session.completedAt) {
          return total + (session.completedAt.getTime() - session.startedAt.getTime())
        }
        return total
      }, 0)

      const timeStudied = this.formatDuration(totalStudyTime)

      // Calculate study streak
      const studyStreak = await this.calculateStudyStreak(userId)

      // Calculate weekly progress (simplified)
      const weeklyProgress = Math.min((totalStudyTime / (7 * 15 * 60 * 1000)) * 100, 100) // 15 min per day goal

      // Calculate improvement rate (simplified)
      const improvementRate = testResults.length > 1
        ? Math.max(0, (((testResults[0]?.score || 0) / 100) * 100) - (((testResults[testResults.length - 1]?.score || 0) / 100) * 100))
        : 0

      return {
        weeklyProgress: Math.round(weeklyProgress),
        improvementRate: Math.round(improvementRate),
        studyStreak,
        completedTests,
        averageScore: Math.round(averageScore),
        timeStudied,
        weakAreas: ['Grammaire', 'Vocabulaire'], // Placeholder
        strongAreas: ['Compréhension orale'], // Placeholder
        nextRecommendations: [] // Placeholder
      }
    } catch (error) {
      logger.error('Error getting analytics data:', error)
      return {
        weeklyProgress: 0,
        improvementRate: 0,
        studyStreak: 0,
        completedTests: 0,
        averageScore: 0,
        timeStudied: '0h 0m',
        weakAreas: [],
        strongAreas: [],
        nextRecommendations: []
      }
    }
  }

  // Calculate study streak
  private static async calculateStudyStreak(userId: string): Promise<number> {
    try {
      const [sessions, testResults, lessonProgress, lessonCompletions, liveParticipation, immigrationSims, voiceSims] = await Promise.all([
        prisma.simulation.findMany({
          where: { userId, startedAt: { not: null } },
          select: { startedAt: true },
          orderBy: { startedAt: 'desc' }
        }),
        prisma.testAttempt.findMany({
          where: { userId, status: 'COMPLETED', completedAt: { not: null } },
          select: { completedAt: true },
          orderBy: { completedAt: 'desc' }
        }),
        // Lesson progress updates count as study activity
        prisma.userProgress.findMany({
          where: { userId },
          select: { updatedAt: true },
          orderBy: { updatedAt: 'desc' },
          take: 200
        }),
        // Lesson completions count as study activity
        prisma.lessonCompletion.findMany({
          where: { userId },
          select: { completedAt: true },
          orderBy: { completedAt: 'desc' },
          take: 200
        }),
        // Live session participation counts as study activity
        prisma.liveSessionParticipant.findMany({
          where: { userId },
          select: { joinedAt: true },
          orderBy: { joinedAt: 'desc' },
          take: 100
        }),
        // Immigration simulations count as study activity
        prisma.immigrationSimulation.findMany({
          where: { userId },
          select: { createdAt: true, completedAt: true },
          orderBy: { createdAt: 'desc' },
          take: 100
        }),
        // Voice simulations (TCF/TEF oral) count as study activity
        prisma.voiceSimulation.findMany({
          where: { userId },
          select: { createdAt: true, updatedAt: true },
          orderBy: { createdAt: 'desc' },
          take: 100
        })
      ])

      // Build a set of active day timestamps (midnight UTC) for O(1) lookup
      const activeDays = new Set<number>()

      const addDay = (date: Date | null | undefined) => {
        if (!date) return
        const d = new Date(date)
        d.setHours(0, 0, 0, 0)
        activeDays.add(d.getTime())
      }

      for (const s of sessions) addDay(s.startedAt)
      for (const t of testResults) addDay(t.completedAt)
      for (const lp of lessonProgress) addDay(lp.updatedAt)
      for (const lc of lessonCompletions) addDay(lc.completedAt)
      for (const live of liveParticipation) addDay(live.joinedAt)
      for (const imm of immigrationSims) { addDay(imm.completedAt); addDay(imm.createdAt) }
      for (const voice of voiceSims) addDay(voice.createdAt)

      let streak = 0
      const today = new Date()
      today.setHours(0, 0, 0, 0)

      for (let i = 0; i < 90; i++) { // Check last 90 days
        const checkDate = new Date(today)
        checkDate.setDate(checkDate.getDate() - i)

        if (activeDays.has(checkDate.getTime())) {
          streak++
        } else if (i > 0) { // Allow today to have no activity without breaking streak
          break
        }
      }

      return streak
    } catch (error) {
      logger.error('Error calculating study streak:', error)
      return 0
    }
  }

  // Format duration in milliseconds to readable format
  private static formatDuration(milliseconds: number): string {
    const hours = Math.floor(milliseconds / (1000 * 60 * 60))
    const minutes = Math.floor((milliseconds % (1000 * 60 * 60)) / (1000 * 60))

    if (hours > 0) {
      return `${hours}h ${minutes}min`
    }
    return `${minutes}min`
  }

  // Get timezone from country
  private static getTimezoneFromCountry(country: string): string {
    const timezoneMap: { [key: string]: string } = {
      'Canada': 'America/Toronto',
      'France': 'Europe/Paris',
      'Belgium': 'Europe/Brussels',
      'Switzerland': 'Europe/Zurich',
      'United States': 'America/New_York',
      'United Kingdom': 'Europe/London',
      'Germany': 'Europe/Berlin',
      'Spain': 'Europe/Madrid',
      'Italy': 'Europe/Rome'
    }

    return timezoneMap[country] || 'America/Toronto'
  }
}
