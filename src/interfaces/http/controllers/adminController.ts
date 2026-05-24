import { Request, Response } from 'express';
import { AdminService } from '@domain/use-cases/AdminService';
import { UserService } from '@domain/use-cases/UserService';
import { AnalyticsService } from '@domain/use-cases/AnalyticsService';
import { asyncHandler } from '@interfaces/http/middleware/errorHandler';
import { ApiResponse } from '@shared/types';
import { logger } from '@shared/utils/logger';
import { UserRole } from '@prisma/client';

export class AdminController {
  /**
   * Get admin dashboard data
   */
  static getDashboard = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const timeframe = req.query.timeframe as string || '30d';
    const metrics = req.query.metrics as string;

    const dashboardData = await AdminService.getDashboardData(timeframe, metrics);

    const response: ApiResponse = {
      success: true,
      data: dashboardData,
      message: 'Admin dashboard data retrieved successfully'
    };

    res.status(200).json(response);
  });

  /**
   * Get system health metrics
   */
  static getSystemHealth = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const healthData = await AdminService.getSystemHealth();

    const response: ApiResponse = {
      success: true,
      data: healthData,
      message: 'System health data retrieved successfully'
    };

    res.status(200).json(response);
  });

  /**
   * Get business metrics
   */
  static getBusinessMetrics = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const period = req.query.period as string || '30d';
    const category = req.query.category as string;

    const metrics = await AdminService.getBusinessMetrics(period, category);

    const response: ApiResponse = {
      success: true,
      data: metrics,
      message: 'Business metrics retrieved successfully'
    };

    res.status(200).json(response);
  });

  /**
   * Get technical metrics
   */
  static getTechnicalMetrics = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const metrics = await AdminService.getTechnicalMetrics();

    const response: ApiResponse = {
      success: true,
      data: metrics,
      message: 'Technical metrics retrieved successfully'
    };

    res.status(200).json(response);
  });

  /**
   * Get all users with advanced filtering (Admin only)
   */
  static getAllUsers = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 20;
    const search = req.query.search as string;
    const roles = req.query.role as string | string[]; // Handle single or multiple roles
    const status = req.query.status as string;
    const subscription = req.query.subscription as string;

    // Convert single role to array if needed and validate roles
    const roleArray = Array.isArray(roles) ? roles : (roles ? [roles] : undefined);
    const validRoles = roleArray?.filter(role => 
      ['STUDENT', 'ADMIN', 'JUNIOR_MANAGER', 'SENIOR_MANAGER'].includes(role)
    ) as UserRole[] | undefined;

    const filters = {
      search,
      role: validRoles, // Pass validated array instead of single role
      status,
      subscription
    };

    const result = await AdminService.getAllUsers({ page, limit }, filters);

    const response: ApiResponse = {
      success: true,
      data: result.users,
      pagination: result.pagination,
      message: 'Users retrieved successfully'
    };

    res.status(200).json(response);
  });

  /**
   * Get a single user by ID (Admin only)
   */
  static getUserById = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { userId } = req.params;

    const user = await AdminService.getUserById(userId);

    const response: ApiResponse = {
      success: true,
      data: user,
      message: 'User retrieved successfully'
    };

    res.status(200).json(response);
  });

  /**
   * Get user's monthly live attendance data
   */
  static getUserLiveAttendanceMonthly = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { userId } = req.params;

    // Get real attendance data from database
    const { PrismaClient } = require('@prisma/client');
    const prisma = new PrismaClient();

    try {
      // Get attendance records for the last 6 months
      const sixMonthsAgo = new Date();
      sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 6);

      const attendanceRecords = await prisma.$queryRaw`
        SELECT 
          DATE_TRUNC('month', ls.date) as month,
          COUNT(*) as total_sessions,
          COUNT(CASE WHEN lsp.attended = true THEN 1 END) as attended_sessions,
          COUNT(CASE WHEN lsp.attended = false THEN 1 END) as missed_sessions
        FROM "live_session_participants" lsp
        JOIN "live_sessions" ls ON lsp."liveSessionId" = ls.id
        WHERE lsp."userId" = ${userId} 
        AND ls.date >= ${sixMonthsAgo}
        GROUP BY DATE_TRUNC('month', ls.date)
        ORDER BY month DESC
        LIMIT 6
      ` as Array<{
        month: Date;
        total_sessions: bigint;
        attended_sessions: bigint;
        missed_sessions: bigint;
      }>;

      const attendanceData = attendanceRecords.map(record => {
        const total = Number(record.total_sessions);
        const attended = Number(record.attended_sessions);
        const attendanceRate = total > 0 ? Math.round((attended / total) * 100) : 0;
        
        return {
          month: new Date(record.month).toLocaleDateString('en-US', { month: 'short' }),
          totalSessions: total,
          attendedSessions: attended,
          missedSessions: Number(record.missed_sessions),
          attendanceRate
        };
      });

      const response: ApiResponse = {
        success: true,
        data: attendanceData,
        message: 'User monthly attendance data retrieved successfully'
      };

      res.status(200).json(response);
    } finally {
      await prisma.$disconnect();
    }
  });

  /**
   * Get user's live attendance sessions
   */
  static getUserLiveAttendanceSessions = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { userId } = req.params;

    // Get real session data from database
    const { PrismaClient } = require('@prisma/client');
    const prisma = new PrismaClient();

    try {
      const sessions = await prisma.$queryRaw`
        SELECT 
          ls.id as "sessionId",
          ls.title as "sessionTitle",
          ls.instructor as "instructorName",
          ls.date as "scheduledTime",
          ls.duration,
          lsp.attended,
          lsp."joinedAt" as "joinTime",
          lsp."leftAt" as "leaveTime",
          CASE 
            WHEN lsp."leftAt" IS NOT NULL AND lsp."joinedAt" IS NOT NULL 
            THEN EXTRACT(EPOCH FROM (lsp."leftAt" - lsp."joinedAt"))/60 
            ELSE NULL 
          END as "attendanceDuration",
          'Live Session' as "courseName",
          ls.title as "courseTitle"
        FROM "live_session_participants" lsp
        JOIN "live_sessions" ls ON lsp."liveSessionId" = ls.id
        WHERE lsp."userId" = ${userId}
        ORDER BY ls.date DESC
        LIMIT 20
      ` as Array<{
        sessionId: string;
        sessionTitle: string;
        courseName: string;
        courseTitle: string;
        scheduledTime: Date;
        duration: number;
        attended: boolean;
        instructorName: string;
        joinTime?: Date;
        leaveTime?: Date;
        attendanceDuration?: number;
      }>;

      const response: ApiResponse = {
        success: true,
        data: sessions,
        message: 'User live attendance sessions retrieved successfully'
      };

      res.status(200).json(response);
    } finally {
      await prisma.$disconnect();
    }
  });

  /**
   * Get user's subscription information
   */
  static getUserSubscription = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { userId } = req.params;

    // Get real subscription data from database
    const { PrismaClient } = require('@prisma/client');
    const prisma = new PrismaClient();

    try {
      const subscription = await prisma.subscription.findFirst({
        where: { userId },
        orderBy: { createdAt: 'desc' }
      });

      if (!subscription) {
        const response: ApiResponse = {
          success: true,
          data: null,
          message: 'No subscription found for this user'
        };
        res.status(200).json(response);
        return;
      }

      const subscriptionData = {
        plan: subscription.tier,
        status: subscription.status,
        nextBillingDate: subscription.currentPeriodEnd,
        lastPaymentDate: subscription.currentPeriodStart,
        amount: 0, // Amount is in SubscriptionPlan table
        currency: 'CFA',
        billingCycle: subscription.billingCycle,
        autoRenew: subscription.autoRenew,
        endDate: subscription.endDate
      };

      const response: ApiResponse = {
        success: true,
        data: subscriptionData,
        message: 'User subscription information retrieved successfully'
      };

      res.status(200).json(response);
    } finally {
      await prisma.$disconnect();
    }
  });

  /**
   * Get user's payment history
   */
  static getUserPayments = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { userId } = req.params;

    // Get real payment data from database
    const { PrismaClient } = require('@prisma/client');
    const prisma = new PrismaClient();

    try {
      const payments = await prisma.payment.findMany({
        where: { userId },
        include: {
          user: {
            select: {
              id: true,
              firstName: true,
              lastName: true
            }
          }
        },
        orderBy: { createdAt: 'desc' },
        take: 50 // Limit to last 50 payments
      });

      const paymentData = payments.map(payment => ({
        id: payment.id,
        amount: payment.amount,
        currency: payment.currency,
        status: payment.status,
        paymentMethod: payment.paymentMethod,
        createdAt: payment.createdAt,
        description: payment.type || 'Payment',
        invoiceId: payment.transactionId
      }));

      const response: ApiResponse = {
        success: true,
        data: paymentData,
        message: 'User payment history retrieved successfully'
      };

      res.status(200).json(response);
    } finally {
      await prisma.$disconnect();
    }
  });

  /**
   * Get user statistics
   */
  static getUserStats = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { userId } = req.params;

    // Get real user statistics from database
    const { PrismaClient } = require('@prisma/client');
    const prisma = new PrismaClient();

    try {
      // Get test attempts count
      const testAttempts = await prisma.testAttempt.count({
        where: { userId }
      });

      // Get voice simulations count
      const voiceSimulations = await prisma.voiceSimulation.count({
        where: { userId }
      });

      // Get immigration simulations count
      const immigrationSimulations = await prisma.immigrationSimulation.count({
        where: { userId }
      });

      // Get completed courses count (status is a string, not enum)
      const completedCourses = await prisma.courseEnrollment.count({
        where: { 
          userId,
          status: 'COMPLETED'
        }
      });

      // Get TCF/TEF test attempts (looking for tests with TCF/TEF in title or type)
      const tcfTefAttempts = await prisma.testAttempt.count({
        where: { 
          userId,
          test: {
            OR: [
              {
                title: {
                  contains: 'TCF',
                  mode: 'insensitive'
                }
              },
              {
                title: {
                  contains: 'TEF',
                  mode: 'insensitive'
                }
              }
            ]
          }
        }
      });

      const statsData = {
        testsCompleted: testAttempts,
        voiceSimulationsCompleted: voiceSimulations,
        immigrationSimulationsCompleted: immigrationSimulations,
        coursesCompleted: completedCourses,
        tcfTefCompleted: tcfTefAttempts
      };

      const response: ApiResponse = {
        success: true,
        data: statsData,
        message: 'User statistics retrieved successfully'
      };

      res.status(200).json(response);
    } finally {
      await prisma.$disconnect();
    }
  });

  /**
   * Update user status
   */
  static updateUserStatus = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { userId } = req.params;
    const { status } = req.body;

    // Validate status value
    const validStatuses = ['ACTIVE', 'INACTIVE', 'SUSPENDED'];
    if (!validStatuses.includes(status)) {
      res.status(400).json({
        success: false,
        message: 'Invalid status. Must be ACTIVE, INACTIVE, or SUSPENDED'
      });
      return;
    }

    try {
      // Update user status using AdminService
      const updatedUser = await AdminService.updateUserStatus(userId, status);

      const response: ApiResponse = {
        success: true,
        data: updatedUser,
        message: `User status updated to ${status} successfully`
      };

      logger.info('User status updated', {
        userId,
        newStatus: status,
        updatedBy: req.user?.id
      });

      res.status(200).json(response);
    } catch (error: any) {
      logger.error('Failed to update user status', {
        userId,
        status,
        error: error.message
      });

      res.status(500).json({
        success: false,
        message: 'Failed to update user status',
        error: error.message
      });
    }
  });

  /**
   * Get user analytics
   */
  static getUserAnalytics = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { userId } = req.params;
    const period = req.query.period as string || '30d';

    const analytics = await AdminService.getUserAnalytics(userId, period);

    const response: ApiResponse = {
      success: true,
      data: analytics,
      message: 'User analytics retrieved successfully'
    };

    res.status(200).json(response);
  });

  /**
   * Get managers list
   */
  static getManagers = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const role = req.query.role as UserRole;
    const team = req.query.team as string;
    const performance = req.query.performance as string;

    const filters = { role, team, performance };
    const managers = await AdminService.getManagers(filters);

    const response: ApiResponse = {
      success: true,
      data: managers,
      message: 'Managers retrieved successfully'
    };

    res.status(200).json(response);
  });

  /**
   * Get tutors with comprehensive statistics
   */
  static getTutors = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 20;
    const search = req.query.search as string;

    const filters = {
      search,
      role: ['JUNIOR_MANAGER', 'SENIOR_MANAGER'] as UserRole[] // Get both tutor roles
    };

    const result = await AdminService.getTutors({ page, limit }, filters);

    const response: ApiResponse = {
      success: true,
      data: result.tutors,
      pagination: result.pagination,
      message: 'Tutors retrieved successfully'
    };

    res.status(200).json(response);
  });

  /**
   * Create new manager
   */
  static createManager = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const managerData = req.body;
    const createdById = req.user?.userId;

    if (!createdById) {
      res.status(401).json({
        success: false,
        error: { message: 'Authentication required' }
      });
      return;
    }

    const manager = await AdminService.createManager(managerData, createdById);

    const response: ApiResponse = {
      success: true,
      data: { manager },
      message: 'Manager created successfully'
    };

    logger.info('Manager created', { managerId: manager.id, createdById });

    res.status(201).json(response);
  });

  /**
   * Update manager
   */
  static updateManager = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { managerId } = req.params;
    const updateData = req.body;
    const updatedById = req.user?.userId;

    if (!updatedById) {
      res.status(401).json({
        success: false,
        error: { message: 'Authentication required' }
      });
      return;
    }

    const manager = await AdminService.updateManager(managerId, updateData, updatedById);

    const response: ApiResponse = {
      success: true,
      data: { manager },
      message: 'Manager updated successfully'
    };

    logger.info('Manager updated', { managerId, updatedById });

    res.status(200).json(response);
  });

  /**
   * Delete manager
   */
  static deleteManager = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { managerId } = req.params;
    const deletedById = req.user?.userId;

    logger.info('Delete manager request', { managerId, deletedById });

    if (!deletedById) {
      logger.warn('Delete manager: Authentication required', { managerId });
      res.status(401).json({
        success: false,
        error: { message: 'Authentication required' }
      });
      return;
    }

    if (!managerId) {
      logger.warn('Delete manager: Manager ID missing', { deletedById });
      res.status(400).json({
        success: false,
        error: { message: 'Manager ID is required' }
      });
      return;
    }

    try {
      await AdminService.deleteManager(managerId, deletedById);

      const response: ApiResponse = {
        success: true,
        message: 'Manager deleted successfully'
      };

      logger.info('Manager deleted successfully via controller', { managerId, deletedById });

      res.status(200).json(response);
    } catch (error: any) {
      logger.error('Delete manager failed in controller', { managerId, deletedById, error: error.message });
      
      if (error.message === 'Manager not found') {
        res.status(404).json({
          success: false,
          error: { message: 'Manager not found' }
        });
        return;
      }

      res.status(500).json({
        success: false,
        error: { message: error.message || 'Failed to delete manager' }
      });
    }
  });

  /**
   * Get manager performance analytics
   */
  static getManagerPerformance = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { managerId } = req.params;
    const period = req.query.period as string || '30d';

    const performance = await AdminService.getManagerPerformance(managerId, period);

    const response: ApiResponse = {
      success: true,
      data: performance,
      message: 'Manager performance retrieved successfully'
    };

    res.status(200).json(response);
  });

  /**
   * Get admin profile statistics
   */
  static getStatistics = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const stats = await AdminService.getStatistics();

    const response: ApiResponse = {
      success: true,
      data: stats,
      message: 'Admin statistics retrieved successfully'
    };

    res.status(200).json(response);
  });

  /**
   * Get teaching performance analytics
   */
  static getTeachingAnalytics = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const period = req.query.period as string || '7d';
    const analytics = await AdminService.getTeachingAnalytics(period);

    const response: ApiResponse = {
      success: true,
      data: analytics,
      message: 'Teaching analytics retrieved successfully'
    };

    res.status(200).json(response);
  });

  /**
   * Get analytics data
   */
  static getAnalytics = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const category = req.query.category as string;
    const timeframe = req.query.timeframe as string || '30d';
    const filters = req.query.filters as string;

    const analytics = await AdminService.getAnalytics(category, timeframe, filters);

    const response: ApiResponse = {
      success: true,
      data: analytics,
      message: 'Analytics data retrieved successfully'
    };

    res.status(200).json(response);
  });

  /**
   * Generate custom report
   */
  static generateReport = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const reportConfig = req.body;
    const generatedById = req.user?.userId;

    if (!generatedById) {
      res.status(401).json({
        success: false,
        error: { message: 'Authentication required' }
      });
      return;
    }

    const report = await AdminService.generateReport(reportConfig, generatedById);

    const response: ApiResponse = {
      success: true,
      data: { report },
      message: 'Report generated successfully'
    };

    res.status(200).json(response);
  });

  /**
   * Export analytics data
   */
  static exportData = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const format = req.query.format as string || 'csv';
    const filters = req.query.filters as string;
    const exportedById = req.user?.userId;

    if (!exportedById) {
      res.status(401).json({
        success: false,
        error: { message: 'Authentication required' }
      });
      return;
    }

    const exportData = await AdminService.exportData(format, filters, exportedById);

    const response: ApiResponse = {
      success: true,
      data: exportData,
      message: 'Data exported successfully'
    };

    res.status(200).json(response);
  });

  /**
   * Health check for admin service
   */
  static healthCheck = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const response: ApiResponse = {
      success: true,
      data: {
        service: 'admin',
        status: 'healthy',
        timestamp: new Date().toISOString()
      },
      message: 'Admin service is healthy'
    };

    res.status(200).json(response);
  });

  /**
   * Get review requests for admin/senior managers
   */
  static getReviewRequests = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const userId = req.user?.userId;
    const userRole = req.user?.role;

    if (!userId) {
      res.status(401).json({
        success: false,
        error: { message: 'Authentication required' }
      });
      return;
    }

    const reviewRequests = await AdminService.getReviewRequests(userId, userRole);

    const response: ApiResponse = {
      success: true,
      data: reviewRequests,
      message: 'Review requests retrieved successfully'
    };

    res.status(200).json(response);
  });

  /**
   * Handle review request action (accept/reject/complete)
   */
  static handleReviewRequest = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { id } = req.params;
    const { action, response: responseMessage, humanFeedback, humanScore } = req.body;
    const userId = req.user?.userId;

    if (!userId) {
      res.status(401).json({
        success: false,
        error: { message: 'Authentication required' }
      });
      return;
    }

    const result = await AdminService.handleReviewRequest(id, action, {
      tutorId: userId,
      response: responseMessage,
      humanFeedback,
      humanScore
    });

    const response: ApiResponse = {
      success: true,
      data: result,
      message: `Review request ${action}ed successfully`
    };

    res.status(200).json(response);
  });

  /**
   * Create subscription plan
   */
  static createSubscriptionPlan = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const planData = req.body;
    const plan = await AdminService.createSubscriptionPlan(planData);

    const response: ApiResponse = {
      success: true,
      data: plan,
      message: 'Subscription plan created successfully'
    };

    res.status(201).json(response);
  });

  /**
   * Get all subscription plans
   */
  static getSubscriptionPlans = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const plans = await AdminService.getSubscriptionPlans();

    const response: ApiResponse = {
      success: true,
      data: plans,
      message: 'Subscription plans retrieved successfully'
    };

    res.status(200).json(response);
  });

  /**
   * Get subscription plan by ID
   */
  static getSubscriptionPlanById = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { id } = req.params;
    const plan = await AdminService.getSubscriptionPlanById(id);

    const response: ApiResponse = {
      success: true,
      data: plan,
      message: 'Subscription plan retrieved successfully'
    };

    res.status(200).json(response);
  });

  /**
   * Update subscription plan
   */
  static updateSubscriptionPlan = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    try {
      const { id } = req.params;
      const updateData = req.body;
      
      logger.info('📥 Controller received update request', { id, updateData });
      
      const plan = await AdminService.updateSubscriptionPlan(id, updateData);

      const response: ApiResponse = {
        success: true,
        data: plan,
        message: 'Subscription plan updated successfully'
      };

      res.status(200).json(response);
    } catch (error: any) {
      logger.error('❌ Controller error updating subscription plan', { 
        errorMessage: error?.message, 
        errorStack: error?.stack,
        errorCode: error?.code,
        errorName: error?.name
      });
      throw error; // Let asyncHandler handle it
    }
  });

  /**
   * Delete subscription plan
   */
  static deleteSubscriptionPlan = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { id } = req.params;
    await AdminService.deleteSubscriptionPlan(id);

    const response: ApiResponse = {
      success: true,
      data: null,
      message: 'Subscription plan deleted successfully'
    };

    res.status(200).json(response);
  });

  /**
   * Get subscription analytics
   */
  static getSubscriptionAnalytics = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const analytics = await AdminService.getSubscriptionAnalytics();

    const response: ApiResponse = {
      success: true,
      data: analytics,
      message: 'Subscription analytics retrieved successfully'
    };

    res.status(200).json(response);
  });

  // ===== AUDIO SIMULATION MANAGEMENT =====

  /**
   * Get all audio simulations with filtering
   */
  static getAudioSimulations = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { page = 1, limit = 20, status, level, search } = req.query;
    
    const filters = {
      page: parseInt(page as string),
      limit: parseInt(limit as string),
      status: status as string,
      level: level as string,
      search: search as string
    };

    const result = await AdminService.getAudioSimulations(filters);

    const response: ApiResponse = {
      success: true,
      data: result,
      message: 'Audio simulations retrieved successfully'
    };

    res.status(200).json(response);
  });

  /**
   * Get specific audio simulation details
   */
  static getAudioSimulation = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { id } = req.params;
    
    const simulation = await AdminService.getAudioSimulation(id);

    const response: ApiResponse = {
      success: true,
      data: simulation,
      message: 'Audio simulation retrieved successfully'
    };

    res.status(200).json(response);
  });

  /**
   * Create new audio simulation template
   */
  static createAudioSimulation = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    try {
      // Log incoming data for debugging
      console.log('📝 Creating audio simulation with data:', {
        title: req.body.title,
        description: req.body.description?.substring(0, 50),
        descriptionLength: req.body.description?.length,
        hasSubscription: Array.isArray(req.body.subscription),
        subscriptionCount: req.body.subscription?.length,
        hasExtractedQuestions: Array.isArray(req.body.extractedQuestions),
        extractedQuestionsCount: req.body.extractedQuestions?.length
      });

      const simulationData = {
        ...req.body,
        userId: req.user?.id || req.user?.userId || 'system' // Add userId from authenticated user
      };
      
      const simulation = await AdminService.createAudioSimulation(simulationData);

      const response: ApiResponse = {
        success: true,
        data: simulation,
        message: 'Audio simulation created successfully'
      };

      res.status(201).json(response);
    } catch (error: any) {
      console.error('❌ Error creating audio simulation:', error);
      throw error; // Let asyncHandler handle it
    }
  });

  /**
   * Update audio simulation template
   */
  static updateAudioSimulation = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { id } = req.params;
    const updateData = req.body;
    
    const simulation = await AdminService.updateAudioSimulation(id, updateData);

    const response: ApiResponse = {
      success: true,
      data: simulation,
      message: 'Audio simulation updated successfully'
    };

    res.status(200).json(response);
  });

  /**
   * Delete audio simulation template
   */
  static deleteAudioSimulation = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { id } = req.params;
    
    await AdminService.deleteAudioSimulation(id);

    const response: ApiResponse = {
      success: true,
      data: null,
      message: 'Audio simulation deleted successfully'
    };

    res.status(200).json(response);
  });

  // ===== IMMIGRATION SIMULATION MANAGEMENT =====

  /**
   * Get all immigration simulations with filtering
   */
  static getImmigrationSimulations = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { page = 1, limit = 20, status, country, immigrationType, level, search } = req.query;
    
    const filters = {
      page: parseInt(page as string),
      limit: parseInt(limit as string),
      status: status as string,
      country: country as string,
      immigrationType: immigrationType as string,
      level: level as string,
      search: search as string
    };

    const result = await AdminService.getImmigrationSimulations(filters);

    const response: ApiResponse = {
      success: true,
      data: result,
      message: 'Immigration simulations retrieved successfully'
    };

    res.status(200).json(response);
  });

  /**
   * Get specific immigration simulation details
   */
  static getImmigrationSimulation = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { id } = req.params;
    
    const simulation = await AdminService.getImmigrationSimulation(id);

    const response: ApiResponse = {
      success: true,
      data: simulation,
      message: 'Immigration simulation retrieved successfully'
    };

    res.status(200).json(response);
  });

  /**
   * Create new immigration simulation template
   */
  static createImmigrationSimulation = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const simulationData = req.body;
    
    const simulation = await AdminService.createImmigrationSimulation(simulationData);

    const response: ApiResponse = {
      success: true,
      data: simulation,
      message: 'Immigration simulation created successfully'
    };

    res.status(201).json(response);
  });

  /**
   * Update immigration simulation template
   */
  static updateImmigrationSimulation = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { id } = req.params;
    const updateData = req.body;
    
    const simulation = await AdminService.updateImmigrationSimulation(id, updateData);

    const response: ApiResponse = {
      success: true,
      data: simulation,
      message: 'Immigration simulation updated successfully'
    };

    res.status(200).json(response);
  });

  /**
   * Delete immigration simulation template
   */
  static deleteImmigrationSimulation = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { id } = req.params;
    
    await AdminService.deleteImmigrationSimulation(id);

    const response: ApiResponse = {
      success: true,
      data: null,
      message: 'Immigration simulation deleted successfully'
    };

    res.status(200).json(response);
  });

  /**
   * Get admin personal stats (total actions, sessions count, moderated content)
   */
  static getPersonalStats = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { PrismaClient } = require('@prisma/client');
    const prisma = new PrismaClient();

    try {
      const adminId = req.user?.id;
      if (!adminId) {
        res.status(401).json({ success: false, message: 'Unauthorized' });
        return;
      }

      // Get total actions from analytics events
      const totalActions = await prisma.analyticsEvent.count({
        where: { userId: adminId }
      });

      // Get audit log actions (moderation/admin actions)
      const auditActions = await prisma.auditLog.count({
        where: { userId: adminId }
      });

      // Get managed users count (for managers)
      const managedUsers = await prisma.user.count({
        where: { 
          managerId: adminId,
          role: 'STUDENT'
        }
      });

      // Get created content count
      const createdCourses = await prisma.course.count({
        where: { authorId: adminId }
      });

      const createdTests = await prisma.test.count({
        where: { authorId: adminId }
      });

      // Get active test sessions count
      const sessionsCount = await prisma.testSession.count({
        where: { userId: adminId }
      });

      const statsData = {
        totalActions: totalActions + auditActions,
        sessionsCount: sessionsCount || 1, // At least current session
        contentModerated: auditActions,
        managedUsers,
        createdContent: createdCourses + createdTests,
        lastActive: new Date().toISOString()
      };

      const response: ApiResponse = {
        success: true,
        data: statsData,
        message: 'Personal stats retrieved successfully'
      };

      res.status(200).json(response);
    } finally {
      await prisma.$disconnect();
    }
  });

  /**
   * Get admin activity log
   */
  static getActivityLog = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { PrismaClient } = require('@prisma/client');
    const prisma = new PrismaClient();

    try {
      const adminId = req.user?.id;
      if (!adminId) {
        res.status(401).json({ success: false, message: 'Unauthorized' });
        return;
      }

      const limit = parseInt(req.query.limit as string) || 20;

      // Get audit log actions (admin actions)
      const auditLogs = await prisma.auditLog.findMany({
        where: { userId: adminId },
        take: limit,
        orderBy: { createdAt: 'desc' }
      });

      // Get analytics events
      const analyticsEvents = await prisma.analyticsEvent.findMany({
        where: { userId: adminId },
        take: limit,
        orderBy: { createdAt: 'desc' }
      });

      // Combine and format activities
      const activities = [
        ...auditLogs.map((log: any) => ({
          id: log.id,
          type: 'system',
          action: log.action,
          target: log.resource + (log.resourceId ? ` #${log.resourceId.slice(-6)}` : ''),
          timestamp: log.createdAt,
          status: 'info'
        })),
        ...analyticsEvents.map((event: any) => ({
          id: event.id,
          type: mapEventTypeToActivity(event.eventType),
          action: formatEventAction(event.eventType),
          target: event.metadata?.target || event.metadata?.courseName || event.metadata?.testName || '',
          timestamp: event.createdAt,
          status: 'info'
        }))
      ]
        .sort((a: any, b: any) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
        .slice(0, limit);

      const response: ApiResponse = {
        success: true,
        data: { activities },
        message: 'Activity log retrieved successfully'
      };

      res.status(200).json(response);
    } finally {
      await prisma.$disconnect();
    }
  });
}

// Helper functions
function mapEventTypeToActivity(eventType: string): string {
  const typeMap: Record<string, string> = {
    'user_login': 'user',
    'user_registered': 'user',
    'course_created': 'content',
    'course_updated': 'content',
    'course_published': 'content',
    'test_created': 'content',
    'test_updated': 'content',
    'settings_updated': 'settings',
    'user_updated': 'user',
    'payment_received': 'payment'
  };
  return typeMap[eventType] || 'system';
}

function formatEventAction(eventType: string): string {
  const actionMap: Record<string, string> = {
    'user_login': 'Logged in',
    'user_registered': 'User registered',
    'course_created': 'Created course',
    'course_updated': 'Updated course',
    'course_published': 'Published course',
    'test_created': 'Created test',
    'test_updated': 'Updated test',
    'settings_updated': 'Updated settings',
    'user_updated': 'Updated user',
    'payment_received': 'Payment received'
  };
  return actionMap[eventType] || eventType.replace(/_/g, ' ');
}
