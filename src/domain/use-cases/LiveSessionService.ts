import { prisma } from '@/lib/prisma';
import {
  NotFoundError,
  ValidationError,
  ConflictError,
  AuthorizationError
} from '@interfaces/http/middleware/errorHandler';
import { UserRole, SubscriptionTier, LiveSessionStatus } from '@prisma/client';
import { logger } from '@shared/utils/logger';
import { AgoraService } from './AgoraService';
import { cacheService } from './CacheService';
import { RealTimeMessagingService } from './RealTimeMessagingService';
import {
  CreateLiveSessionRequest,
  LiveSessionWithDetails,
  PaginationParams,
  FilterParams
} from '@shared/types';
import cron from 'node-cron';



export class LiveSessionService {
  /**
   * Create a new live session (Manager/Admin only)
   */
  static async createLiveSession(
    sessionData: CreateLiveSessionRequest,
    createdById: string,
    creatorRole: UserRole
  ): Promise<LiveSessionWithDetails> {
    try {
      // Check authorization
      if (![UserRole.ADMIN, UserRole.SENIOR_MANAGER, UserRole.JUNIOR_MANAGER].includes(creatorRole as any)) {
        throw new AuthorizationError('Access denied. Manager role required.');
      }

      // Validate session date is in the future
      if (new Date(sessionData.date) <= new Date()) {
        throw new ValidationError('Session date must be in the future');
      }

      // Implement access control based on manager role and session requirements
      if (creatorRole === UserRole.JUNIOR_MANAGER) {
        // Junior managers can only create sessions up to B1 level and ESSENTIAL tier
        const allowedLevels = ['A1', 'A2', 'B1'];
        const allowedTiers = ['FREE', 'ESSENTIAL'];

        if (sessionData.level && !allowedLevels.includes(sessionData.level)) {
          throw new AuthorizationError('Junior managers can only create sessions up to B1 level');
        }

        if (sessionData.requiredTier && !allowedTiers.includes(sessionData.requiredTier)) {
          throw new AuthorizationError('Junior managers can only create sessions for FREE and ESSENTIAL tiers');
        }

        // Junior managers cannot create 1-on-1 sessions (maxParticipants must be > 1)
        if (sessionData.maxParticipants <= 1) {
          throw new AuthorizationError('Junior managers cannot create 1-on-1 sessions');
        }
      }

      // Senior managers and admins can create any type of session
      if (creatorRole === UserRole.SENIOR_MANAGER || creatorRole === UserRole.ADMIN) {
        // Only senior managers and admins can create PRO tier 1-on-1 sessions
        if (sessionData.requiredTier === 'PRO' && sessionData.maxParticipants === 1) {
          // This is allowed for senior managers and admins
        }
      }

      // Create live session
      const liveSession = await prisma.liveSession.create({
        data: {
          ...sessionData,
          createdById,
          status: LiveSessionStatus.SCHEDULED
        },
        include: {
          createdBy: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
              profileImage: true
            }
          },
          participants: true
        }
      });

      logger.info('Live session created successfully', { 
        sessionId: liveSession.id, 
        title: liveSession.title,
        createdById 
      });

      return liveSession;
    } catch (error) {
      logger.error('Failed to create live session', { sessionData, createdById, error });
      throw error;
    }
  }

  /**
   * Get live session by ID with Redis caching
   */
  static async getLiveSessionById(
    sessionId: string, 
    userId?: string
  ): Promise<LiveSessionWithDetails> {
    try {
      const cacheKey = `live_session:${sessionId}`;
      
      // Check cache first (60 second TTL for live sessions)
      const cached = await cacheService.get<LiveSessionWithDetails>(cacheKey);
      if (cached) {
        logger.debug('Live session cache hit', { sessionId });
        return cached;
      }
      
      const liveSession = await prisma.liveSession.findUnique({
        where: { id: sessionId },
        include: {
          createdBy: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              role: true,
              email: true,
              profileImage: true
            }
          },
          participants: {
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
          _count: {
            select: {
              participants: true
            }
          }
        }
      });

      if (!liveSession) {
        throw new NotFoundError('Live session not found');
      }

      // Check if user has access to this session
      if (liveSession.requiredTier !== SubscriptionTier.FREE && userId) {
        const user = await prisma.user.findUnique({
          where: { id: userId },
          select: { subscriptionTier: true, role: true }
        });

        // Admins and managers (content providers) have full access to all sessions
        if (user && [UserRole.ADMIN, UserRole.SENIOR_MANAGER, UserRole.JUNIOR_MANAGER].includes(user.role as any)) {
          // Content providers have full access - no subscription check needed
        } else if (user && !this.hasAccessToTier(user.subscriptionTier, liveSession.requiredTier)) {
          throw new AuthorizationError('Subscription upgrade required to access this session');
        }
      }

      // Add computed fields
      const sessionWithDetails: LiveSessionWithDetails = {
        ...liveSession,
        participantCount: liveSession.participants.length,
        isRegistered: userId ? liveSession.participants.some(p => p.userId === userId) : false,
        isFavorited: false // Will be calculated separately if needed
      };

      // Cache for 60 seconds (live sessions change frequently)
      await cacheService.set(cacheKey, sessionWithDetails, 60);
      logger.debug('Live session cached', { sessionId });

      return sessionWithDetails;
    } catch (error) {
      logger.error('Failed to get live session by ID', { sessionId, userId, error });
      throw error;
    }
  }

  /**
   * Get all live sessions with pagination and filtering
   */
  static async getAllLiveSessions(
    pagination: PaginationParams,
    filters: FilterParams,
    userId?: string
  ): Promise<{
    sessions: LiveSessionWithDetails[];
    pagination: {
      page: number;
      limit: number;
      total: number;
      totalPages: number;
    };
  }> {
    try {
      const { page = 1, limit = 10, sortBy = 'date', sortOrder = 'asc' } = pagination;
      const { search, level, category, tier, status, createdById } = filters;

      // Get user subscription tier and role if userId is provided
      let userSubscriptionTier: SubscriptionTier | null = null;
      let userRole: string | null = null;
      if (userId) {
        const user = await prisma.user.findUnique({
          where: { id: userId },
          select: { subscriptionTier: true, role: true }
        });
        userSubscriptionTier = user?.subscriptionTier || null;
        userRole = user?.role || null;
      }

      // Build where clause
      const where: any = {
        // Filter out one-on-one sessions from public listing
        isOneOnOne: false
      };

      // Admins and managers can see ALL sessions regardless of subscription tier
      const isContentProvider = userRole && [
        UserRole.ADMIN, UserRole.SENIOR_MANAGER, UserRole.JUNIOR_MANAGER
      ].includes(userRole as any);

      if (!isContentProvider) {
        // Filter by subscription tier access - only show sessions user can access
        if (userSubscriptionTier) {
          const tierHierarchy = {
            [SubscriptionTier.FREE]: 0,
            [SubscriptionTier.ESSENTIAL]: 1,
            [SubscriptionTier.PREMIUM]: 2,
            [SubscriptionTier.PRO]: 3
          };
          const userTierLevel = tierHierarchy[userSubscriptionTier] || 0;
          
          const allowedTiers = Object.entries(tierHierarchy)
            .filter(([_, level]) => level <= userTierLevel)
            .map(([tier, _]) => tier as SubscriptionTier);
          
          where.requiredTier = { in: allowedTiers };
        } else {
          // User is not authenticated - only show FREE sessions
          where.requiredTier = SubscriptionTier.FREE;
        }
      }

      if (search) {
        where.OR = [
          { title: { contains: search, mode: 'insensitive' } },
          { titleEn: { contains: search, mode: 'insensitive' } },
          { description: { contains: search, mode: 'insensitive' } },
          { instructor: { contains: search, mode: 'insensitive' } },
          { tags: { has: search } }
        ];
      }

      if (level) {
        where.level = level;
      }

      if (category) {
        where.category = category;
      }

      if (tier) {
        const requestedTier = tier.toUpperCase() as SubscriptionTier;
        // For content providers (admins/managers), allow any tier filter
        if (!isContentProvider) {
          // Regular users must respect subscription tier access
          if (userSubscriptionTier) {
            const tierHierarchy = {
              [SubscriptionTier.FREE]: 0,
              [SubscriptionTier.ESSENTIAL]: 1,
              [SubscriptionTier.PREMIUM]: 2,
              [SubscriptionTier.PRO]: 3
            };
            const userTierLevel = tierHierarchy[userSubscriptionTier] || 0;
            const requestedTierLevel = tierHierarchy[requestedTier] || 0;
            
            if (requestedTierLevel <= userTierLevel) {
              where.requiredTier = requestedTier;
            } else {
              where.requiredTier = { in: [] };
            }
          } else {
            if (requestedTier === SubscriptionTier.FREE) {
              where.requiredTier = SubscriptionTier.FREE;
            } else {
              where.requiredTier = { in: [] };
            }
          }
        } else {
          // Admin/manager: allow filtering by any tier directly
          where.requiredTier = requestedTier;
        }
      }

      // Filter sessions created by specific user (for /created endpoint)
      if (createdById) {
        where.createdById = createdById;
      }

      if (status) {
        // Handle comma-separated status values
        if (typeof status === 'string' && status.includes(',')) {
          const statusArray = status.split(',').map(s => s.trim()) as LiveSessionStatus[];
          where.status = { in: statusArray };
        } else {
          where.status = status as LiveSessionStatus;
        }
      }

      // Get total count
      const total = await prisma.liveSession.count({ where });

      // Get live sessions
      const sessions = await prisma.liveSession.findMany({
        where,
        include: {
          createdBy: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
              profileImage: true
            }
          },
          participants: userId ? {
            where: { userId }
          } : {
            take: 0
          },
          _count: {
            select: {
              participants: true
            }
          }
        },
        orderBy: { [sortBy]: sortOrder },
        skip: (page - 1) * limit,
        take: limit
      });

      const totalPages = Math.ceil(total / limit);

      // Add computed fields
      const sessionsWithDetails: LiveSessionWithDetails[] = sessions.map(session => ({
        ...session,
        participantCount: session._count.participants,
        isRegistered: session.participants.length > 0,
        isFavorited: false // Will be calculated separately if needed
      }));

      return {
        sessions: sessionsWithDetails,
        pagination: {
          page,
          limit,
          total,
          totalPages
        }
      };
    } catch (error) {
      logger.error('Failed to get all live sessions', { error });
      throw error;
    }
  }

  /**
   * Register for live session
   */
  static async registerForSession(sessionId: string, userId: string): Promise<void> {
    try {
      // Check if session exists
      const session = await prisma.liveSession.findUnique({
        where: { id: sessionId },
        include: {
          participants: true
        }
      });

      if (!session) {
        throw new NotFoundError('Live session not found');
      }

      if (session.status !== LiveSessionStatus.SCHEDULED && session.status !== LiveSessionStatus.LIVE) {
        throw new ValidationError('Cannot register for this session');
      }

      // Check if session is in the future (only for SCHEDULED sessions)
      if (session.status === LiveSessionStatus.SCHEDULED && session.date <= new Date()) {
        throw new ValidationError('Cannot register for past sessions');
      }

      // Check user subscription tier
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { subscriptionTier: true, role: true }
      });

      if (!user) {
        throw new NotFoundError('User not found');
      }

      // Admins and managers (content providers) have full access to all sessions
      if (![UserRole.ADMIN, UserRole.SENIOR_MANAGER, UserRole.JUNIOR_MANAGER].includes(user.role as any)) {
        if (!this.hasAccessToTier(user.subscriptionTier, session.requiredTier)) {
          throw new AuthorizationError('Subscription upgrade required to register for this session');
        }
      }

      // Check if already registered
      const existingParticipant = await prisma.liveSessionParticipant.findUnique({
        where: {
          userId_liveSessionId: {
            userId,
            liveSessionId: sessionId
          }
        }
      });

      if (existingParticipant) {
        throw new ConflictError('Already registered for this session');
      }

      // Check if session is full
      if (session.participants.length >= session.maxParticipants) {
        throw new ValidationError('Session is full');
      }

      // Create participant record
      await prisma.liveSessionParticipant.create({
        data: {
          userId,
          liveSessionId: sessionId,
          joinedAt: new Date()
        }
      });

      // Track live session usage for subscription limits
      try {
        const { UsageTracker } = await import('./subscriptions/UsageTracker');
        await UsageTracker.incrementQuota(userId, 'LIVE_SESSION');
      } catch (usageError: any) {
        logger.error('Failed to track live session usage', { userId, sessionId, error: usageError.message });
      }

      logger.info('User registered for live session successfully', { sessionId, userId });
    } catch (error) {
      logger.error('Failed to register for live session', { sessionId, userId, error });
      throw error;
    }
  }

  /**
   * Unregister from live session
   */
  static async unregisterFromSession(sessionId: string, userId: string): Promise<void> {
    try {
      // Check if registration exists
      const participant = await prisma.liveSessionParticipant.findUnique({
        where: {
          userId_liveSessionId: {
            userId,
            liveSessionId: sessionId
          }
        }
      });

      if (!participant) {
        throw new NotFoundError('Not registered for this session');
      }

      // Check if session hasn't started yet
      const session = await prisma.liveSession.findUnique({
        where: { id: sessionId }
      });

      if (!session) {
        throw new NotFoundError('Live session not found');
      }

      if (session.status === LiveSessionStatus.LIVE) {
        throw new ValidationError('Cannot unregister from a live session');
      }

      // Delete participant record
      await prisma.liveSessionParticipant.delete({
        where: {
          userId_liveSessionId: {
            userId,
            liveSessionId: sessionId
          }
        }
      });

      logger.info('User unregistered from live session successfully', { sessionId, userId });
    } catch (error) {
      logger.error('Failed to unregister from live session', { sessionId, userId, error });
      throw error;
    }
  }

  /**
   * Update session status (Creator/Admin only)
   */
  static async updateSessionStatus(
    sessionId: string,
    newStatus: LiveSessionStatus,
    userId: string,
    userRole: UserRole
  ): Promise<LiveSessionWithDetails> {
    try {
      console.log('🔍 LiveSessionService.updateSessionStatus called:', {
        sessionId,
        newStatus,
        userId,
        userRole
      });

      // Get existing session
      const existingSession = await prisma.liveSession.findUnique({
        where: { id: sessionId }
      });

      console.log('📋 Existing session found:', {
        id: existingSession?.id,
        status: existingSession?.status,
        createdById: existingSession?.createdById
      });

      if (!existingSession) {
        throw new NotFoundError('Live session not found');
      }

      // Check authorization - Allow admins, managers, and session creators
      const isAdminOrManager = userRole !== 'STUDENT' && [UserRole.ADMIN, UserRole.SENIOR_MANAGER, UserRole.JUNIOR_MANAGER].includes(userRole as any);
      const isCreator = existingSession.createdById === userId;
      
      console.log('🔐 Authorization check:', {
        isAdminOrManager,
        isCreator,
        userRole,
        sessionCreatorId: existingSession.createdById,
        requestingUserId: userId
      });
      
      if (!isAdminOrManager && !isCreator) {
        throw new AuthorizationError('Access denied. Only admins, managers, or session creators can update session status.');
      }

      // Update session status
      console.log('🔄 Updating session status in database...');
      const updatedSession = await prisma.liveSession.update({
        where: { id: sessionId },
        data: {
          status: newStatus,
          updatedAt: new Date()
        },
        include: {
          createdBy: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
              profileImage: true
            }
          },
          participants: {
            include: {
              user: {
                select: {
                  id: true,
                  firstName: true,
                  lastName: true,
                  email: true
                }
              }
            }
          },
          reminders: {
            where: {
              emailSent: false,
              reminderType: 'status_change'
            },
            include: {
              user: {
                select: {
                  id: true,
                  firstName: true,
                  lastName: true,
                  email: true
                }
              }
            }
          }
        }
      });

      // If status changed from SCHEDULED to LIVE, send reminder emails to all participants with reminders
      if (existingSession.status === 'SCHEDULED' && newStatus === 'LIVE') {
        console.log('📧 Status changed to LIVE - sending reminder emails to participants...');
        const { EmailService } = await import('./EmailService');
        const liveStartedAt = new Date()

        await prisma.liveSessionParticipant.updateMany({
          where: {
            liveSessionId: sessionId
          },
          data: {
            joinedAt: liveStartedAt,
            leftAt: null,
            attended: false
          }
        });
        
        const sessionDate = new Date(updatedSession.date);
        const sessionEnd = new Date(sessionDate.getTime() + (updatedSession.duration * 60 * 1000));
        
        // Send reminder emails to all participants
        for (const participant of updatedSession.participants) {
          try {
            const emailData = {
              firstName: participant.user.firstName || 'Étudiant',
              email: participant.user.email,
              sessionTitle: updatedSession.title,
              sessionDate: sessionDate.toLocaleDateString('fr-FR', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }),
              sessionTime: sessionDate.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }),
              joinUrl: `${process.env.FRONTEND_URL || 'http://localhost:3000'}/live`,
              duration: updatedSession.duration || 60,
              reminderMinutes: 5 // Status change happens 5 minutes before
            };

            await EmailService.sendLiveSessionReminderEmail(emailData);
            console.log(`✅ Reminder email sent to ${participant.user.email}`);
          } catch (error: any) {
            console.error(`❌ Failed to send reminder email to ${participant.user.email}:`, error);
          }
        }

        // Mark status_change reminders as sent
        await prisma.sessionReminder.updateMany({
          where: {
            sessionId,
            reminderType: 'status_change',
            emailSent: false
          },
          data: {
            emailSent: true,
            sentAt: new Date()
          }
        });
      }

      // Emit socket event when session is ended (COMPLETED)
      if (newStatus === 'COMPLETED' || newStatus === 'CANCELLED') {
        const socketService = RealTimeMessagingService.getInstance();
        if (socketService) {
          const io = socketService.getIO();
          const roomName = `live-session:${sessionId}`;
          console.log(`📡 Broadcasting session:ended to ${roomName}`);
          io.to(roomName).emit('live-session:ended', {
            sessionId,
            endedBy: userId,
            endedAt: new Date(),
            reason: newStatus === 'CANCELLED' ? 'cancelled' : 'ended'
          });
        }
      }

      if (newStatus === 'COMPLETED') {
        const completedAt = new Date()
        const participants = updatedSession.participants || []

        for (const participant of participants) {
          const joinedAt = participant.joinedAt ? new Date(participant.joinedAt) : completedAt
          const leftAt = participant.leftAt ? new Date(participant.leftAt) : completedAt
          const attendanceMinutes = Math.max(0, Math.round((leftAt.getTime() - joinedAt.getTime()) / (1000 * 60)))
          const qualifiedForXp = attendanceMinutes >= 30

          try {
            await prisma.liveSessionParticipant.update({
              where: {
                userId_liveSessionId: {
                  userId: participant.userId,
                  liveSessionId: sessionId
                }
              },
              data: {
                leftAt: participant.leftAt ?? completedAt,
                attended: qualifiedForXp
              }
            })
          } catch (participantUpdateError: any) {
            logger.error('Failed to finalize live session attendance', {
              sessionId,
              userId: participant.userId,
              error: participantUpdateError.message
            })
          }

          if (!qualifiedForXp || participant.attended) {
            continue
          }

          try {
            const XPService = require('./XpService').default
            await XPService.awardLiveSessionAttendanceXP(participant.userId, sessionId)
          } catch (xpError: any) {
            logger.error('Failed to award XP for qualified live session attendance', {
              userId: participant.userId,
              sessionId,
              attendanceMinutes,
              error: xpError.message
            })
          }

          try {
            const AchievementTriggerService = require('./AchievementTriggerService').AchievementTriggerService
            await AchievementTriggerService.checkLiveSessionAchievements(participant.userId)
          } catch (achievementError: any) {
            logger.error('Failed to check live session achievements after qualified attendance', {
              userId: participant.userId,
              sessionId,
              attendanceMinutes,
              error: achievementError.message
            })
          }

          try {
            const StudyTrackingService = require('./StudyTrackingService').StudyTrackingService
            await StudyTrackingService.recordDailyActivity(participant.userId, attendanceMinutes, completedAt)
          } catch (activityError: any) {
            logger.error('Failed to record qualified live session activity', {
              userId: participant.userId,
              sessionId,
              attendanceMinutes,
              error: activityError.message
            })
          }
        }
      }

      console.log('✅ Session status updated successfully in database:', {
        sessionId,
        oldStatus: existingSession.status,
        newStatus,
        updatedBy: userId
      });

      logger.info('Live session status updated successfully', { 
        sessionId, 
        oldStatus: existingSession.status,
        newStatus,
        updatedBy: userId 
      });

      return {
        ...updatedSession,
        participantCount: updatedSession.participants?.length || 0,
        isRegistered: false,
        isFavorited: false
      } as LiveSessionWithDetails;
    } catch (error) {
      logger.error('Failed to update session status', { sessionId, newStatus, userId, error });
      throw error;
    }
  }

  /**
   * Eject/kick a participant from the session (Creator/Admin/Manager only)
   */
  static async ejectParticipant(
    sessionId: string,
    participantUserId: string,
    requestingUserId: string,
    requestingUserRole: UserRole
  ): Promise<void> {
    try {
      // Get the session
      const session = await prisma.liveSession.findUnique({
        where: { id: sessionId },
        include: {
          participants: {
            where: { userId: participantUserId },
            include: {
              user: {
                select: {
                  id: true,
                  firstName: true,
                  lastName: true,
                  email: true
                }
              }
            }
          }
        }
      });

      if (!session) {
        throw new NotFoundError('Live session not found');
      }

      // Check if participant is in the session
      if (session.participants.length === 0) {
        throw new NotFoundError('Participant not found in this session');
      }

      // Authorization check
      const isAdminOrManager = requestingUserRole !== 'STUDENT' && 
        [UserRole.ADMIN, UserRole.SENIOR_MANAGER, UserRole.JUNIOR_MANAGER].includes(requestingUserRole as any);
      const isCreator = session.createdById === requestingUserId;

      if (!isAdminOrManager && !isCreator) {
        throw new AuthorizationError('Access denied. Only admins, managers, or session creators can eject participants.');
      }

      // Cannot eject the creator/host
      if (participantUserId === session.createdById) {
        throw new ValidationError('Cannot eject the session host/creator');
      }

      // Remove participant from session
      await prisma.liveSessionParticipant.delete({
        where: {
          userId_liveSessionId: {
            userId: participantUserId,
            liveSessionId: sessionId
          }
        }
      });

      // Emit kick event to the specific user and the session room
      const socketService = RealTimeMessagingService.getInstance();
      if (socketService) {
        const io = socketService.getIO();
        const roomName = `live-session:${sessionId}`;
        
        // Notify the kicked user specifically
        io.to(`user:${participantUserId}`).emit('live-session:kicked', {
          sessionId,
          kickedBy: requestingUserId,
          kickedAt: new Date(),
          reason: 'removed_by_host'
        });

        // Notify other participants that someone left
        io.to(roomName).emit('live-session:participant-left', {
          sessionId,
          userId: participantUserId,
          userName: `${session.participants[0].user.firstName} ${session.participants[0].user.lastName}`,
          leftAt: new Date(),
          reason: 'ejected'
        });
      }

      logger.info('Participant ejected from session', {
        sessionId,
        participantUserId,
        ejectedBy: requestingUserId
      });
    } catch (error) {
      logger.error('Failed to eject participant', { sessionId, participantUserId, requestingUserId, error });
      throw error;
    }
  }

  /**
   * Get user's registered sessions
   */
  static async getUserRegisteredSessions(
    userId: string,
    pagination: PaginationParams
  ): Promise<{
    sessions: LiveSessionWithDetails[];
    pagination: {
      page: number;
      limit: number;
      total: number;
      totalPages: number;
    };
  }> {
    try {
      const { page = 1, limit = 10, sortBy = 'date', sortOrder = 'asc' } = pagination;

      // Get total count
      const total = await prisma.liveSessionParticipant.count({
        where: { userId }
      });

      // Get registered sessions
      const participants = await prisma.liveSessionParticipant.findMany({
        where: { userId },
        include: {
          liveSession: {
            include: {
              createdBy: {
                select: {
                  id: true,
                  firstName: true,
                  lastName: true
                }
              },
              _count: {
                select: {
                  participants: true
                }
              }
            }
          }
        },
        orderBy: {
          liveSession: { [sortBy]: sortOrder }
        },
        skip: (page - 1) * limit,
        take: limit
      });

      const totalPages = Math.ceil(total / limit);

      // Transform to LiveSessionWithDetails
      const sessions: LiveSessionWithDetails[] = participants.map(participant => ({
        ...participant.liveSession,
        createdBy: participant.liveSession.createdBy,
        participantCount: participant.liveSession._count.participants,
        isRegistered: true,
        isFavorited: false
      }));

      return {
        sessions,
        pagination: {
          page,
          limit,
          total,
          totalPages
        }
      };
    } catch (error) {
      logger.error('Failed to get user registered sessions', { userId, error });
      throw error;
    }
  }

  /**
   * Update live session (Creator/Admin only)
   */
  static async updateLiveSession(
    sessionId: string,
    userId: string,
    userRole: UserRole | undefined,
    updateData: any
  ): Promise<LiveSessionWithDetails> {
    try {
      // Get the session
      const session = await prisma.liveSession.findUnique({
        where: { id: sessionId },
        include: {
          createdBy: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
              profileImage: true
            }
          },
          _count: {
            select: {
              participants: true
            }
          }
        }
      });

      if (!session) {
        throw new NotFoundError('Live session not found');
      }

      // Check authorization - only creator or admin can update
      if (session.createdById !== userId && userRole !== UserRole.ADMIN) {
        throw new AuthorizationError('You do not have permission to update this session');
      }

      // Update the session
      const updated = await prisma.liveSession.update({
        where: { id: sessionId },
        data: {
          title: updateData.title || session.title,
          description: updateData.description || session.description,
          date: updateData.date || session.date,
          duration: updateData.duration || session.duration,
          maxParticipants: updateData.maxParticipants || session.maxParticipants,
          category: updateData.category || session.category,
          level: updateData.level || session.level,
          tags: updateData.tags || session.tags,
          updatedAt: new Date()
        }
      });

      logger.info('Live session updated', { sessionId, updatedBy: userId });

      // Invalidate cache
      await cacheService.delete(`live_session:${sessionId}`);
      logger.debug('Live session cache invalidated', { sessionId });

      return {
        ...updated,
        createdBy: session.createdBy,
        participantCount: session._count.participants,
        isRegistered: false,
        isFavorited: false
      };
    } catch (error) {
      logger.error('Failed to update live session', { sessionId, userId, error });
      throw error;
    }
  }

  /**
   * Delete live session (Creator/Admin only)
   */
  static async deleteLiveSession(
    sessionId: string,
    userId: string,
    userRole: UserRole | undefined
  ): Promise<void> {
    try {
      // Get the session
      const session = await prisma.liveSession.findUnique({
        where: { id: sessionId }
      });

      if (!session) {
        throw new NotFoundError('Live session not found');
      }

      // Check authorization - only creator or admin can delete
      if (session.createdById !== userId && userRole !== UserRole.ADMIN) {
        throw new AuthorizationError('You do not have permission to delete this session');
      }

      // Delete the session
      await prisma.liveSession.delete({
        where: { id: sessionId }
      });

      // Invalidate cache
      await cacheService.delete(`live_session:${sessionId}`);
      logger.debug('Live session cache invalidated on delete', { sessionId });

      logger.info('Live session deleted', { sessionId, deletedBy: userId });
    } catch (error) {
      logger.error('Failed to delete live session', { sessionId, userId, error });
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
   * Initialize cron jobs for automatic status updates
   * This runs every minute to check for sessions that should change to LIVE 5 minutes before start
   */
  static initializeCronJobs(): void {
    // Check every minute for sessions that should change to LIVE (5 minutes before start)
    cron.schedule('* * * * *', async () => {
      try {
        const now = new Date();
        const fiveMinutesFromNow = new Date(now.getTime() + 5 * 60 * 1000);
        const sixMinutesFromNow = new Date(now.getTime() + 6 * 60 * 1000);

        // Find sessions that are SCHEDULED and should be LIVE now (between 5-6 minutes before start)
        const sessionsToActivate = await prisma.liveSession.findMany({
          where: {
            status: 'SCHEDULED',
            date: {
              gte: fiveMinutesFromNow,
              lte: sixMinutesFromNow
            }
          },
          include: {
            participants: {
              include: {
                user: {
                  select: {
                    id: true,
                    firstName: true,
                    lastName: true,
                    email: true
                  }
                }
              }
            }
          }
        });

        if (sessionsToActivate.length > 0) {
          logger.info(`🔄 Found ${sessionsToActivate.length} session(s) to activate (5 minutes before start)`);
        }

        for (const session of sessionsToActivate) {
          try {
            // Update status to LIVE
            await prisma.liveSession.update({
              where: { id: session.id },
              data: { status: 'LIVE' }
            });

            logger.info(`✅ Session ${session.id} status changed to LIVE (5 minutes before start)`);

            // Send reminder emails to all participants
            const { EmailService } = await import('./EmailService');
            const sessionDate = new Date(session.date);

            for (const participant of session.participants) {
              try {
                const emailData = {
                  firstName: participant.user.firstName || 'Étudiant',
                  email: participant.user.email,
                  sessionTitle: session.title,
                  sessionDate: sessionDate.toLocaleDateString('fr-FR', { 
                    weekday: 'long', 
                    year: 'numeric', 
                    month: 'long', 
                    day: 'numeric' 
                  }),
                  sessionTime: sessionDate.toLocaleTimeString('fr-FR', { 
                    hour: '2-digit', 
                    minute: '2-digit' 
                  }),
                  joinUrl: `${process.env.FRONTEND_URL || 'http://localhost:3000'}/live`,
                  duration: session.duration || 60,
                  reminderMinutes: 5
                };

                await EmailService.sendLiveSessionReminderEmail(emailData);
                logger.info(`✅ Reminder email sent to ${participant.user.email} for session ${session.id}`);
              } catch (error: any) {
                logger.error(`❌ Failed to send reminder email to ${participant.user.email}:`, error);
              }
            }

            // Mark status_change reminders as sent
            await prisma.sessionReminder.updateMany({
              where: {
                sessionId: session.id,
                reminderType: 'status_change',
                emailSent: false
              },
              data: {
                emailSent: true,
                sentAt: new Date()
              }
            });
          } catch (error: any) {
            logger.error(`❌ Failed to activate session ${session.id}:`, error);
          }
        }
      } catch (error: any) {
        logger.error('❌ Error in live session cron job:', error);
      }
    });

    logger.info('🕐 Live session status update cron job initialized (runs every minute)');
  }
}
