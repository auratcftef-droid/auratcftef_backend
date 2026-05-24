// Load the correct environment file based on NODE_ENV
// __dirname = backend/src, so ../ = backend/
import dotenv from 'dotenv';
import path from 'path';
const backendRoot = path.resolve(__dirname, '../');
const envFile = process.env.NODE_ENV === 'production' ? '.env.production' : process.env.NODE_ENV === 'staging' ? '.env.dev' : '.env.local';
dotenv.config({ path: path.join(backendRoot, envFile) });

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import compression from 'compression';
import rateLimit from 'express-rate-limit';
import { generalRateLimit, authRateLimit, sensitiveRateLimit, uploadRateLimit, aiChatRateLimit } from '@interfaces/http/middleware/productionRateLimiter';
import swaggerUi from 'swagger-ui-express';
import { createServer } from 'http';
import { config } from '@config/environment';
import { logger } from '@shared/utils/logger';
import { swaggerSpec } from '@config/swagger';
import { errorHandler } from '@interfaces/http/middleware/errorHandler';
import { notFoundHandler } from '@interfaces/http/middleware/notFoundHandler';
import { authRoutes } from '@interfaces/http/routes/auth';
import { userRoutes } from '@interfaces/http/routes/users';
import { courseRoutes } from '@interfaces/http/routes/courses';
import { testRoutes } from '@interfaces/http/routes/tests';
import { subscriptionRoutes } from '@interfaces/http/routes/subscriptions';
import { liveSessionRoutes } from '@interfaces/http/routes/liveSessions';
import { notificationRoutes } from '@interfaces/http/routes/notifications';
import { contentRoutes } from '@interfaces/http/routes/content';
import { analyticsRoutes } from '@interfaces/http/routes/analytics';
import { healthRoutes } from '@interfaces/http/routes/health';
import pusherAuthRoutes from '@interfaces/http/routes/pusherAuth';
import { adminRoutes } from '@interfaces/http/routes/admin';
import { managerRoutes } from '@interfaces/http/routes/manager';
import { postRoutes } from '@interfaces/http/routes/posts';
import presenceRoutes from './interfaces/http/routes/presence';
import { favoriteRoutes } from '@interfaces/http/routes/favorites';
import searchRoutes from '@interfaces/http/routes/searchRoutes';
import commentRoutes from '@interfaces/http/routes/commentRoutes';
import courseContentRoutes from '@interfaces/http/routes/courseContentRoutes';
import fileUploadRoutes from '@interfaces/http/routes/fileUploadRoutes';
import paymentRoutes from '@interfaces/http/routes/paymentRoutes';
import agoraRoutes from '@interfaces/http/routes/agoraRoutes';
import aiChatRoutes from '@interfaces/http/routes/aiChat';
import voiceSimulationRoutes from '@interfaces/http/routes/voiceSimulation';
import immigrationSimulationRoutes from '@interfaces/http/routes/immigrationSimulation';
import floatingAiAssistantRoutes from '@interfaces/http/routes/floatingAiAssistant';
import { requestLogger, errorLogger, performanceMonitor } from '@interfaces/http/middleware/requestLogger';
import simulationRoutes from '@interfaces/http/routes/simulations';
import aiRoutes from '@interfaces/http/routes/ai';
import marketplaceRoutes from '@interfaces/http/routes/marketplaceRoutes';
import marketplaceApiRoutes from '@interfaces/http/routes/marketplace';
import contentManagementRoutes from '@interfaces/http/routes/contentManagement';
import messagesRoutes from '@interfaces/http/routes/messages';
import fallbackRoutes from '@interfaces/http/routes/fallback';
import aiAssistantRoutes from '@interfaces/http/routes/aiAssistant';
import enhancedFileManagementRoutes from '@interfaces/http/routes/enhancedFileManagement';
import { successStoriesRoutes } from '@interfaces/http/routes/successStories';
import { testimonialRoutes } from '@interfaces/http/routes/testimonials';
import likesRoutes from '@interfaces/http/routes/likes';
import homeRoutes from '@interfaces/http/routes/home'
import challengeRoutes from '@interfaces/http/routes/challenges';
import achievementRoutes from '@interfaces/http/routes/achievements';
import dailyGoalRoutes from '@interfaces/http/routes/dailyGoals';
import { teacherRoutes } from '@interfaces/http/routes/teachers';
import userActivityRoutes from '@interfaces/http/routes/userActivity';
import moderationRoutes from '@interfaces/http/routes/moderation';
import { studyTrackingRoutes } from '@interfaces/http/routes/studyTracking';
import { chatRoomService } from '@domain/use-cases/ChatRoomService';
import { RealTimeMessagingService } from '@domain/use-cases/RealTimeMessagingService';
import { MessageQueueWorker } from '@domain/use-cases/MessageQueueWorker';
import { ReminderSchedulerService } from '@domain/use-cases/ReminderSchedulerService';
import { monitoringService } from '@domain/use-cases/MonitoringService';
import { checkRedisHealth } from '@config/redis';
import { checkDatabaseHealth } from '@config/database';

const app = express();
const server = createServer(app);

// Security middleware - Fixed for image CORS
app.use(helmet({
  crossOriginResourcePolicy: { policy: "cross-origin" }, // Allow cross-origin images
  contentSecurityPolicy: {
    directives: {
      ...helmet.contentSecurityPolicy.getDefaultDirectives(),
      "img-src": ["'self'", "data:", "http://localhost:3001", "https:"],
    },
  },
}));

// CORS configuration - Support multiple origins for production and development
// Enhanced origin parsing to handle comma-separated strings from environment variables
const parseOrigins = (origins: string | undefined): string[] => {
  if (!origins) return [];
  return origins.split(',').map(o => o.trim()).filter(Boolean);
};

// Dev Vercel deployments
const devVercelUrls = [
  'https://aura-admin-dev.vercel.app',
  'https://auratcf-manager-frontend.vercel.app',
  'https://aura-stud-dev.vercel.app',
];

// Production Vercel deployments
const prodVercelUrls = [
  'https://aura-admin-platform.vercel.app',
  'https://aura-manager-platform.vercel.app',
  'https://aura-student-platform.vercel.app',
];

// Local development ports for all three apps
const localDevUrls = [
  'http://localhost:3000',  // student-app default
  'http://localhost:3001',  // manager-app default
  'http://localhost:3002',  // admin-app default
];

const allowedOrigins = [
  ...localDevUrls,
  ...devVercelUrls,
  ...prodVercelUrls,
  ...parseOrigins(config.corsOrigin),
  ...parseOrigins(process.env.FRONTEND_URL),
  process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : null,  // Dynamic Vercel preview
  process.env.NEXT_PUBLIC_VERCEL_URL ? `https://${process.env.NEXT_PUBLIC_VERCEL_URL}` : null,
].filter(Boolean) as string[];

app.use(cors({
  origin: (origin, callback) => {
    // Allow requests with no origin (like mobile apps or curl requests)
    if (!origin) return callback(null, true);

    // Check if origin is in allowed list
    if (allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      // Log for debugging
      logger.warn('CORS blocked origin:', origin);
      callback(new Error('Not allowed by CORS'));
    }
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'X-Device-Id', 'X-Lang', 'x-app-section']
}));


// Rate limiting - Different limits for different environments
const limiter = rateLimit({
  windowMs: config.rateLimitWindowMs,
  max: config.rateLimitMaxRequests,
  message: {
    error: 'Too many requests from this IP, please try again later.',
    retryAfter: Math.ceil(config.rateLimitWindowMs / 1000)
  },
  standardHeaders: true,
  legacyHeaders: false,
  // Skip rate limiting for development
  skip: (req) => {
    if (config.nodeEnv === 'development') {
      console.log('🔓 Rate limiting skipped for development');
      return true;
    }
    return false;
  },
  // Custom key generator for better production scaling
  keyGenerator: (req) => {
    // In production, you might want to use user ID instead of IP
    // For now, use IP but this can be enhanced
    return req.ip || req.connection.remoteAddress || 'unknown';
  }
});

// Apply rate limiting based on environment
if (config.nodeEnv === 'production') {
  // Production: Use sophisticated rate limiting
  app.use('/api/', generalRateLimit);
  app.use('/api/auth/', authRateLimit);
  app.use('/api/auth/reset-password', sensitiveRateLimit);
  app.use('/api/auth/change-password', sensitiveRateLimit);
  app.use('/api/upload/', uploadRateLimit);
  app.use('/api/ai-chat/', aiChatRateLimit);
  app.use('/api/ai/', aiChatRateLimit);           // Course content gen, quiz gen, etc.
  app.use('/api/ai-assistant/', aiChatRateLimit); // Voice/text assistant
  console.log('🔒 Production rate limiting enabled with tiered limits');
} else {
  // Development: Use basic rate limiting or disable
  app.use('/api/', limiter);
  console.log('🔓 Development rate limiting enabled (relaxed limits)');
}

// Body parsing middleware - Increased limits for large file uploads (10GB)
app.use(express.json({ limit: '10gb' }));
app.use(express.urlencoded({ extended: true, limit: '10gb' }));

// Compression middleware
app.use(compression());

// Logging middleware
app.use(morgan('combined', {
  stream: {
    write: (message: string) => logger.info(message.trim())
  }
}));

// Enhanced request logging and performance monitoring
app.use(requestLogger);
app.use(performanceMonitor);

// Swagger documentation
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec, {
  explorer: true,
  customCss: '.swagger-ui .topbar { display: none }',
  customSiteTitle: 'TCF/TEF API Documentation'
}));

// Health check route (before other routes)
app.use('/health', healthRoutes);

// API routes
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/courses', courseRoutes);
app.use('/api/tests', testRoutes);
app.use('/api/subscriptions', subscriptionRoutes);
app.use('/api/live-sessions', liveSessionRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/content', contentRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/manager', managerRoutes);
app.use('/api/posts', postRoutes);
app.use('/api/favorites', favoriteRoutes);
app.use('/api/search', searchRoutes);
app.use('/api', commentRoutes);
app.use('/api/course-content', courseContentRoutes);
app.use('/api/upload', fileUploadRoutes);
app.use('/api/files', fileUploadRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/agora', agoraRoutes);
app.use('/api/ai-chat', aiChatRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/voice-simulation', voiceSimulationRoutes);
app.use('/api/immigration-simulation', immigrationSimulationRoutes);
app.use('/api/floating-ai-assistant', floatingAiAssistantRoutes);
app.use('/api/simulations', simulationRoutes);
// Marketplace routes - registered early to ensure /marketplace/specialties works
app.use('/api', marketplaceRoutes);
// Note: marketplaceApiRoutes is deprecated - using marketplaceRoutes instead
// app.use('/api/marketplace', marketplaceApiRoutes);
app.use('/api/messages', messagesRoutes);
app.use('/api/success-stories', successStoriesRoutes);
app.use('/api/fallback', fallbackRoutes);
app.use('/api/content-management', contentManagementRoutes);
app.use('/api/ai-assistant', aiAssistantRoutes);
app.use('/api/file-management', enhancedFileManagementRoutes);
app.use('/api/likes', likesRoutes);
app.use('/api/home', homeRoutes);
app.use('/api/challenges', challengeRoutes);
app.use('/api/achievements', achievementRoutes);
app.use('/api/daily-goals', dailyGoalRoutes);
app.use('/api/teachers', teacherRoutes);
app.use('/api/user', userActivityRoutes);
app.use('/api', moderationRoutes);
app.use('/api/health', healthRoutes);
app.use('/api/pusher', pusherAuthRoutes);
app.use('/api/presence', presenceRoutes);
app.use('/api/study', studyTrackingRoutes);

// Static file serving for uploads
app.use('/uploads', express.static('uploads'));

// 404 handler
app.use(notFoundHandler);

// Enhanced error logging
app.use(errorLogger);

// Global error handler
app.use(errorHandler);

// Initialize real-time messaging service (this includes Socket.IO)
const realTimeMessagingService = new RealTimeMessagingService(server);

// Initialize Socket.IO chat service (use the same Socket.IO instance)
// chatRoomService.initialize(server); // Commented out to prevent duplicate Socket.IO initialization

// Initialize message queue worker
const messageQueueWorker = new MessageQueueWorker();

// Reminder scheduler interval (will be set when server starts)
let reminderSchedulerInterval: NodeJS.Timeout | null = null;

// Start monitoring service
monitoringService.start();

// Start server
const PORT = config.port || 3001;

server.listen(PORT, async () => {
  console.log(`🚀 Server running on port ${PORT}`);
  console.log(`📊 Environment: ${config.nodeEnv}`);
  console.log(`🔗 Database: ${config.databaseUrl ? 'Connected' : 'Not configured'}`);
  console.log(`💬 Socket.IO chat service initialized`);
  console.log(`📨 Real-time messaging service initialized`);
  console.log(`⚡ Message queue worker initialized`);
  console.log(`📊 Monitoring service started`);

  // Check database health (actually test connection)
  const dbHealth = await checkDatabaseHealth();
  const dbStatus = dbHealth.healthy ? 'Connected' : 'Connection failed';
  console.log(`🔗 Database: ${dbStatus}`);

  // Check Redis health - wait up to 10 seconds for all clients to be ready
  let redisHealth = false;
  for (let i = 0; i < 10; i++) {
    redisHealth = await checkRedisHealth();
    if (redisHealth) break;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  console.log(`🔴 Redis: ${redisHealth ? 'Connected' : 'Not connected'}`);

  // Start message queue worker only after Redis is ready to avoid stream errors
  if (redisHealth) {
    try {
      await messageQueueWorker.start();
      console.log(`🔄 Message queue worker started`);
    } catch (error) {
      console.error(`❌ Failed to start message queue worker:`, error);
    }
  } else {
    console.warn(`⚠️ Message queue worker skipped - Redis not ready`);
  }

  // Start reminder scheduler
  try {
    reminderSchedulerInterval = ReminderSchedulerService.startScheduler();
    console.log(`🕐 Reminder scheduler started`);
    logger.info(`🕐 Reminder scheduler started`);
  } catch (error) {
    console.error(`❌ Failed to start reminder scheduler:`, error);
  }

  // Initialize live session status update cron job (auto-change to LIVE 5 minutes before)
  try {
    const { LiveSessionService } = await import('@domain/use-cases/LiveSessionService');
    LiveSessionService.initializeCronJobs();
    console.log(`🔄 Live session status update cron job started`);
    logger.info(`🔄 Live session status update cron job started`);
  } catch (error) {
    console.error(`❌ Failed to start live session cron job:`, error);
  }

  // Initialize usage tracker quota reset cron job
  try {
    const { UsageTracker } = await import('@domain/use-cases/subscriptions/UsageTracker');
    UsageTracker.initializeCronJobs();
    console.log(`🔄 Usage tracker quota reset cron job started`);
    logger.info(`🔄 Usage tracker quota reset cron job started`);
  } catch (error) {
    console.error(`❌ Failed to start usage tracker cron job:`, error);
  }

  // DATABASE HEARTBEAT: Keep Neon DB awake (prevent auto-sleep after 5 mins)
  setInterval(async () => {
    try {
      const { prisma } = await import('@infrastructure/prisma/connection');
      await prisma.$queryRaw`SELECT 1`;
      // logger.debug('💓 Database heartbeat sent');
    } catch (err) {
      console.warn('⚠️ Database heartbeat failed:', err.message);
    }
  }, 3 * 60 * 1000); // Run every 3 minutes (Neon sleeps after 5)
  console.log('💓 Database heartbeat scheduled (every 3 mins)');

  logger.info(`🚀 Server running on port ${PORT}`);
  logger.info(`📊 Environment: ${config.nodeEnv}`);
  logger.info(`🔗 Database: ${dbStatus}`);
  logger.info(`💬 Socket.IO chat service initialized`);
  logger.info(`📨 Real-time messaging service initialized`);
  logger.info(`⚡ Message queue worker initialized`);
  logger.info(`📊 Monitoring service started`);
  logger.info(`🔴 Redis: ${redisHealth ? 'Connected' : 'Not connected'}`);
});

// Graceful shutdown
process.on('SIGTERM', async () => {
  logger.info('SIGTERM received, shutting down gracefully');

  // Stop services
  if (messageQueueWorker) {
    await messageQueueWorker.stop();
  }

  // Stop reminder scheduler
  if (reminderSchedulerInterval) {
    ReminderSchedulerService.stopScheduler(reminderSchedulerInterval);
  }

  monitoringService.stop();

  process.exit(0);
});

process.on('SIGINT', async () => {
  logger.info('SIGINT received, shutting down gracefully');

  // Stop services
  if (messageQueueWorker) {
    await messageQueueWorker.stop();
  }

  // Stop reminder scheduler
  if (reminderSchedulerInterval) {
    ReminderSchedulerService.stopScheduler(reminderSchedulerInterval);
  }

  monitoringService.stop();

  process.exit(0);
});
