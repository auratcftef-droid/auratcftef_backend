import { Server as SocketIOServer } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import Redis from 'ioredis';
import { MessagingService } from './MessagingService';
import { logger } from '@shared/utils/logger';
import { redisPubClient, redisSubClient, messageQueueRedis } from '@config/redis';

// Extend Socket interface to include custom properties
declare module 'socket.io' {
  interface Socket {
    userId?: string;
    userRole?: string;
    userName?: string;
  }
}

export class RealTimeMessagingService {
  private io: SocketIOServer;
  private messagingService: MessagingService;
  private connectedUsers: Map<string, string> = new Map(); // userId -> socketId
  private userRooms: Map<string, Set<string>> = new Map(); // userId -> Set<roomIds>
  private typingUsers: Map<string, Map<string, number>> = new Map(); // roomId -> Map<userId, timestamp>
  private messageQueue: Redis | null;
  private static instance: RealTimeMessagingService | null = null;

  constructor(server: any) {
    // Singleton pattern
    if (RealTimeMessagingService.instance) {
      return RealTimeMessagingService.instance;
    }
    RealTimeMessagingService.instance = this;
    // All allowed origins for Socket.IO CORS
    const devVercelUrls = [
      'https://aura-admin-dev.vercel.app',
      'https://auratcf-manager-frontend.vercel.app',
      'https://aura-stud-dev.vercel.app',
    ];
    const prodVercelUrls = [
      'https://aura-admin-platform.vercel.app',
      'https://aura-manager-platform.vercel.app',
      'https://aura-student-platform.vercel.app',
    ];
    const localDevUrls = [
      'http://localhost:3000',
      'http://localhost:3001',
      'http://localhost:3002',
    ];
    const socketOrigins = [
      ...localDevUrls,
      ...devVercelUrls,
      ...prodVercelUrls,
      process.env.FRONTEND_URL,
      process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : null,
      process.env.NEXT_PUBLIC_VERCEL_URL ? `https://${process.env.NEXT_PUBLIC_VERCEL_URL}` : null,
    ].filter(Boolean) as string[];

    this.io = new SocketIOServer(server, {
      cors: {
        origin: socketOrigins,
        methods: ["GET", "POST"],
        credentials: true
      },
      transports: ['websocket', 'polling'],
      // Performance optimizations
      pingTimeout: 60000,
      pingInterval: 25000,
      maxHttpBufferSize: 1e6, // 1MB
      allowEIO3: true,
    });

    // Set up Redis adapter for horizontal scaling (if Redis is available and connected)
    // Use shared Redis clients from config/redis.ts to avoid duplicate connections
    // Fire and forget - will set up adapter when Redis is ready
    this.setupRedisAdapter().catch((error) => {
      logger.warn('Redis adapter setup error (non-blocking):', error);
    });

    this.messagingService = new MessagingService(this.io);
    this.messageQueue = messageQueueRedis; // Use shared messageQueueRedis instead of creating new client

    this.initializeSocketHandlers();
    this.initializeCleanupTasks();

    logger.info('Real-time messaging service initialized');
  }

  /**
   * Set up Redis adapter for Socket.IO clustering
   * Only sets up adapter if Redis is configured and clients are ready
   */
  private async setupRedisAdapter() {
    // Check if Redis is configured (same logic as redis.ts)
    const isRedisEnabled = !!process.env.REDIS_HOST && process.env.REDIS_HOST !== 'localhost';

    if (!isRedisEnabled) {
      logger.info('Socket.IO using default adapter (Redis not configured - REDIS_HOST not set)');
      return;
    }

    if (!redisPubClient || !redisSubClient) {
      logger.info('Socket.IO using default adapter (Redis clients not available)');
      return;
    }

    // Check if clients are connected
    const pubStatus = redisPubClient.status;
    const subStatus = redisSubClient.status;

    logger.info(`Redis client status - Pub: ${pubStatus}, Sub: ${subStatus}`);

    // If not connected, wait a bit for connection (max 5 seconds)
    if (pubStatus !== 'ready' || subStatus !== 'ready') {
      logger.info('Redis clients not ready, waiting for connection (max 5s)...');

      try {
        // Wait for connection with timeout
        await Promise.race([
          Promise.all([
            new Promise<void>((resolve) => {
              if (pubStatus === 'ready') {
                resolve();
                return;
              }
              const timeout = setTimeout(() => {
                redisPubClient.removeListener('ready', onReady);
                resolve(); // Resolve anyway to not block
              }, 5000);
              const onReady = () => {
                clearTimeout(timeout);
                resolve();
              };
              redisPubClient.once('ready', onReady);
            }),
            new Promise<void>((resolve) => {
              if (subStatus === 'ready') {
                resolve();
                return;
              }
              const timeout = setTimeout(() => {
                redisSubClient.removeListener('ready', onReady);
                resolve(); // Resolve anyway to not block
              }, 5000);
              const onReady = () => {
                clearTimeout(timeout);
                resolve();
              };
              redisSubClient.once('ready', onReady);
            })
          ]),
          new Promise<void>((_, reject) =>
            setTimeout(() => reject(new Error('Redis connection timeout')), 5000)
          )
        ]);

        // Check status again after waiting
        const finalPubStatus = redisPubClient.status;
        const finalSubStatus = redisSubClient.status;

        if (finalPubStatus !== 'ready' || finalSubStatus !== 'ready') {
          logger.warn(`Redis clients still not ready after wait - Pub: ${finalPubStatus}, Sub: ${finalSubStatus}. Using default adapter.`);
          return;
        }
      } catch (error: any) {
        logger.warn('Redis clients not ready after timeout, using default adapter', {
          error: error?.message || error,
          pubStatus: redisPubClient.status,
          subStatus: redisSubClient.status
        });
        return;
      }
    }

    // Now try to set up the adapter
    try {
      this.io.adapter(createAdapter(redisPubClient, redisSubClient));
      logger.info('✅ Redis adapter configured for Socket.IO clustering');
    } catch (error: any) {
      logger.warn('Redis adapter setup failed - using default adapter', {
        error: error?.message || error,
        pubStatus: redisPubClient.status,
        subStatus: redisSubClient.status
      });
    }
  }

  /**
   * Initialize socket event handlers
   */
  private initializeSocketHandlers() {
    // Authentication middleware
    this.io.use(async (socket, next) => {
      try {
        const token = socket.handshake.auth.token ||
          socket.handshake.headers.authorization?.replace('Bearer ', '');

        if (!token) {
          return next(new Error('Authentication required'));
        }

        // Verify JWT token
        const jwt = require('jsonwebtoken');
        const decoded = jwt.verify(token, process.env.JWT_SECRET);

        socket.userId = decoded.userId;
        socket.userRole = decoded.role;
        socket.userName = `${decoded.firstName} ${decoded.lastName}`;

        next();
      } catch (error) {
        logger.error('Socket authentication failed', { error: error.message });
        next(new Error('Authentication failed'));
      }
    });

    // Connection handling
    this.io.on('connection', (socket) => {
      this.handleConnection(socket);
    });
  }

  /**
   * Handle new socket connection
   */
  private handleConnection(socket: any) {
    const userId = socket.userId;
    const socketId = socket.id;

    // Store user connection
    this.connectedUsers.set(userId, socketId);
    this.userRooms.set(userId, new Set());

    // Join user to their personal room
    socket.join(`user:${userId}`);

    // Set user online
    this.messagingService.setUserOnline(userId, socketId);

    logger.info('User connected to messaging', {
      userId,
      socketId,
      totalConnected: this.connectedUsers.size
    });

    // Handle messaging events
    this.handleMessagingEvents(socket);
    this.handlePresenceEvents(socket);
    this.handleTypingEvents(socket);
    this.handleRoomEvents(socket);

    // Handle disconnection
    socket.on('disconnect', () => {
      this.handleDisconnection(socket);
    });
  }

  /**
   * Handle messaging events
   */
  private handleMessagingEvents(socket: any) {
    const userId = socket.userId;

    // Send message
    socket.on('message:send', async (data) => {
      try {
        const { receiverId, content, type = 'text', metadata } = data;

        // Validate input
        if (!receiverId || !content) {
          socket.emit('message:error', { message: 'Invalid message data' });
          return;
        }

        // Send message through messaging service
        const message = await this.messagingService.sendMessage(
          userId,
          receiverId,
          content,
          type,
          metadata
        );

        // Emit confirmation
        socket.emit('message:sent', message);

        logger.info('Message sent via socket', {
          messageId: message.id,
          senderId: userId,
          receiverId
        });
      } catch (error) {
        logger.error('Failed to send message via socket', { error, userId });
        socket.emit('message:error', { message: error.message });
      }
    });

    // Mark message as read
    socket.on('message:read', async (data) => {
      try {
        const { messageId } = data;
        await this.messagingService.markAsRead(messageId, userId);

        socket.emit('message:read_confirmed', { messageId });
      } catch (error) {
        logger.error('Failed to mark message as read', { error, userId, messageId: data.messageId });
      }
    });

    // Get recent messages
    socket.on('message:get_recent', async (data) => {
      try {
        const { otherUserId, limit = 50 } = data;
        const messages = await this.messagingService.getRecentMessages(userId, otherUserId, limit);

        socket.emit('message:recent', { messages, otherUserId });
      } catch (error) {
        logger.error('Failed to get recent messages', { error, userId });
        socket.emit('message:error', { message: 'Failed to load messages' });
      }
    });

    // Message delivery confirmation
    socket.on('message:delivered', (data) => {
      const { messageId } = data;
      // Broadcast delivery confirmation to sender
      socket.broadcast.emit('message:delivery_confirmed', { messageId, deliveredTo: userId });
    });
  }

  /**
   * Handle presence events
   */
  private handlePresenceEvents(socket: any) {
    const userId = socket.userId;

    // Update presence status
    socket.on('presence:update', (data) => {
      const { status } = data; // online, away, busy, offline

      // Broadcast presence update
      socket.broadcast.emit('presence:updated', {
        userId,
        status,
        timestamp: new Date()
      });

      logger.debug('Presence updated', { userId, status });
    });

    // Request presence of contacts
    socket.on('presence:request', (data) => {
      const { contactIds } = data;
      const presenceData = contactIds.map((contactId: string) => ({
        userId: contactId,
        isOnline: this.connectedUsers.has(contactId),
        lastSeen: new Date() // TODO: Get actual last seen from database
      }));

      socket.emit('presence:response', { presence: presenceData });
    });
  }

  /**
   * Handle typing indicators
   */
  private handleTypingEvents(socket: any) {
    const userId = socket.userId;

    // Start typing
    socket.on('typing:start', (data) => {
      const { roomId } = data;

      if (!this.typingUsers.has(roomId)) {
        this.typingUsers.set(roomId, new Map());
      }

      this.typingUsers.get(roomId)!.set(userId, Date.now());

      // Broadcast typing start
      socket.to(roomId).emit('typing:started', {
        roomId,
        userId,
        timestamp: new Date()
      });

      // Set timeout to stop typing indicator
      setTimeout(() => {
        this.stopTyping(roomId, userId);
      }, 3000);
    });

    // Stop typing
    socket.on('typing:stop', (data) => {
      const { roomId } = data;
      this.stopTyping(roomId, userId);
    });
  }

  /**
   * Stop typing indicator
   */
  private stopTyping(roomId: string, userId: string) {
    if (this.typingUsers.has(roomId)) {
      this.typingUsers.get(roomId)!.delete(userId);

      // Broadcast typing stop
      this.io.to(roomId).emit('typing:stopped', {
        roomId,
        userId,
        timestamp: new Date()
      });
    }
  }

  /**
   * Handle room events
   */
  private handleRoomEvents(socket: any) {
    const userId = socket.userId;

    // Join chat room
    socket.on('room:join', (data) => {
      const { roomId } = data;

      socket.join(roomId);

      // Track user rooms
      if (!this.userRooms.has(userId)) {
        this.userRooms.set(userId, new Set());
      }
      this.userRooms.get(userId)!.add(roomId);

      // Notify others in room
      socket.to(roomId).emit('room:user_joined', {
        roomId,
        userId,
        timestamp: new Date()
      });

      logger.debug('User joined room', { userId, roomId });
    });

    // Live session: hand raise broadcast
    socket.on('live-session:hand-raise', (data) => {
      const { sessionId, raised } = data;
      if (!sessionId) return;

      const roomName = `live-session:${sessionId}`;
      // Broadcast to all others in the session room (not back to sender)
      socket.to(roomName).emit('live-session:hand-raise', {
        sessionId,
        userId,
        raised,
        timestamp: new Date()
      });

      logger.debug('Hand raise broadcast', { userId, sessionId, raised });
    });

    // Live session: screen share start broadcast
    socket.on('live:screen-share:start', (data) => {
      const { sessionId, roomId } = data;
      if (!sessionId && !roomId) return;

      const roomName = roomId || `live-session:${sessionId}`;
      socket.to(roomName).emit('live:screen-share:start', {
        sessionId,
        userId,
        timestamp: new Date()
      });

      logger.debug('Screen share start broadcast', { userId, sessionId });
    });

    // Live session: screen share stop broadcast
    socket.on('live:screen-share:stop', (data) => {
      const { sessionId, roomId } = data;
      if (!sessionId && !roomId) return;

      const roomName = roomId || `live-session:${sessionId}`;
      socket.to(roomName).emit('live:screen-share:stop', {
        sessionId,
        userId,
        timestamp: new Date()
      });

      logger.debug('Screen share stop broadcast', { userId, sessionId });
    });

    // Leave chat room
    socket.on('room:leave', (data) => {
      const { roomId } = data;

      socket.leave(roomId);

      // Remove from user rooms
      this.userRooms.get(userId)?.delete(roomId);

      // Notify others in room
      socket.to(roomId).emit('room:user_left', {
        roomId,
        userId,
        timestamp: new Date()
      });

      logger.debug('User left room', { userId, roomId });
    });
  }

  /**
   * Handle socket disconnection
   */
  private handleDisconnection(socket: any) {
    const userId = socket.userId;
    const socketId = socket.id;

    // Remove user connection
    this.connectedUsers.delete(userId);

    // Leave all rooms
    const userRooms = this.userRooms.get(userId);
    if (userRooms) {
      userRooms.forEach(roomId => {
        socket.to(roomId).emit('room:user_left', {
          roomId,
          userId,
          timestamp: new Date()
        });
      });
      this.userRooms.delete(userId);
    }

    // Set user offline
    this.messagingService.setUserOffline(userId);

    // Clean up typing indicators
    this.typingUsers.forEach((users, roomId) => {
      if (users.has(userId)) {
        users.delete(userId);
        this.io.to(roomId).emit('typing:stopped', {
          roomId,
          userId,
          timestamp: new Date()
        });
      }
    });

    // Release all event listeners on this socket to prevent memory leaks
    // critical at scale (80K users) — each unreleased listener is a memory leak
    socket.removeAllListeners();

    logger.info('User disconnected from messaging', {
      userId,
      socketId,
      totalConnected: this.connectedUsers.size
    });
  }

  /**
   * Initialize cleanup tasks
   */
  private initializeCleanupTasks() {
    // Clean up stale typing indicators every 30 seconds
    setInterval(() => {
      const now = Date.now();
      this.typingUsers.forEach((users, roomId) => {
        users.forEach((timestamp, userId) => {
          if (now - timestamp > 5000) { // 5 seconds timeout
            users.delete(userId);
            this.io.to(roomId).emit('typing:stopped', {
              roomId,
              userId,
              timestamp: new Date()
            });
          }
        });
      });
    }, 30000);

    // Log statistics every minute
    setInterval(() => {
      const stats = this.getStats();
      logger.info('Messaging service stats', stats);
    }, 60000);
  }

  /**
   * Send notification to specific user
   */
  sendNotificationToUser(userId: string, notification: any) {
    const socketId = this.connectedUsers.get(userId);
    if (socketId) {
      this.io.to(socketId).emit('notification', notification);
      return true;
    }
    return false;
  }

  /**
   * Broadcast to all connected users
   */
  broadcast(event: string, data: any) {
    this.io.emit(event, data);
  }

  /**
   * Get service statistics
   */
  getStats() {
    return {
      connectedUsers: this.connectedUsers.size,
      activeRooms: this.userRooms.size,
      typingUsers: Array.from(this.typingUsers.values()).reduce((total, users) => total + users.size, 0),
      uptime: process.uptime(),
      messagingStats: this.messagingService.getStats()
    };
  }

  /**
   * Get Socket.IO instance
   */
  getIO() {
    return this.io;
  }

  /**
   * Emit achievement unlock to user
   */
  emitAchievementUnlock(userId: string, achievement: any) {
    const socketId = this.connectedUsers.get(userId);
    if (socketId) {
      this.io.to(socketId).emit('achievement:unlocked', {
        id: achievement.id,
        title: achievement.title,
        description: achievement.description,
        icon: achievement.icon || '🏆',
        points: achievement.points,
        color: achievement.color || '#2ECC71',
        timestamp: new Date()
      });

      logger.info('Achievement unlock emitted', { userId, achievementId: achievement.id });
      return true;
    }
    return false;
  }

  /**
   * Emit progress update to user
   */
  emitProgressUpdate(userId: string, progressData: any) {
    const socketId = this.connectedUsers.get(userId);
    if (socketId) {
      this.io.to(socketId).emit('progress:update', {
        weeklyProgress: progressData.weeklyProgress,
        averageScore: progressData.averageScore,
        studyStreak: progressData.studyStreak,
        totalStudyTime: progressData.totalStudyTime,
        timestamp: new Date()
      });

      logger.info('Progress update emitted', { userId });
      return true;
    }
    return false;
  }

  /**
   * Get singleton instance
   */
  static getInstance(): RealTimeMessagingService | null {
    return RealTimeMessagingService.instance;
  }

  /**
   * Check if user is online (Redis-based)
   */
  static isUserOnline(userId: string): boolean {
    const instance = RealTimeMessagingService.getInstance();
    return instance ? instance.connectedUsers.has(userId) : false;
  }

  /**
   * Get all online user IDs
   */
  static getOnlineUserIds(): string[] {
    const instance = RealTimeMessagingService.getInstance();
    return instance ? Array.from(instance.connectedUsers.keys()) : [];
  }

  /**
   * Get online status for multiple users
   */
  static getUsersOnlineStatus(userIds: string[]): Map<string, boolean> {
    const instance = RealTimeMessagingService.getInstance();
    if (!instance) return new Map(userIds.map(id => [id, false]));
    
    const status = new Map<string, boolean>();
    userIds.forEach(id => {
      status.set(id, instance.connectedUsers.has(id));
    });
    return status;
  }
}

export default RealTimeMessagingService;
