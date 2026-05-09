import { UserManagementService } from './admin/UserManagementService';
import { PlatformAnalyticsService } from './admin/PlatformAnalyticsService';
import { SystemConfigurationService } from './admin/SystemConfigurationService';
import { UserRole } from '@prisma/client';
import { logger } from '@shared/utils/logger';

interface PaginationOptions {
  page: number;
  limit: number;
}

interface UserFilters {
  search?: string;
  role?: UserRole | UserRole[]; // Allow single role or array of roles
  status?: string;
  subscription?: string;
}

interface ManagerFilters {
  role?: UserRole;
  team?: string;
  performance?: string;
}

/**
 * Facade class that delegates to the new modular Admin Services.
 * This ensures backwards compatibility with existing controllers.
 */
export class AdminService {
  static async updateUserStatus(userId: string, status: string) {
    const { PrismaClient } = require('@prisma/client');
    const prisma = new PrismaClient();

    try {
      // Update user status
      const updatedUser = await prisma.user.update({
        where: { id: userId },
        data: { status },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          role: true,
          status: true,
          lastLoginAt: true,
          createdAt: true
        }
      });

      // If user is being suspended, invalidate all their sessions
      if (status === 'SUSPENDED') {
        await prisma.session.deleteMany({
          where: { userId }
        });
        
        logger.warn('User suspended and sessions invalidated', {
          userId,
          email: updatedUser.email,
          role: updatedUser.role
        });
      }

      return updatedUser;
    } finally {
      await prisma.$disconnect();
    }
  }

  // --- Analytics & Dashboard ---
  static async getDashboardData(timeframe: string, metrics?: string) {
    return PlatformAnalyticsService.getDashboardData(timeframe, metrics);
  }

  static async getEnhancedRecentActivities(startDate: Date) {
    return PlatformAnalyticsService.getEnhancedRecentActivities(startDate);
  }

  static async getSystemHealth() {
    return PlatformAnalyticsService.getSystemHealth();
  }

  static async getBusinessMetrics(period: string, category?: string) {
    return PlatformAnalyticsService.getBusinessMetrics(period, category);
  }

  static async getTechnicalMetrics() {
    return PlatformAnalyticsService.getTechnicalMetrics();
  }

  static async getUserAnalytics(userId: string, period: string) {
    return PlatformAnalyticsService.getUserAnalytics(userId, period);
  }

  static async getManagerPerformance(managerId: string, period: string) {
    return PlatformAnalyticsService.getManagerPerformance(managerId, period);
  }

  static async getAnalytics(category?: string, timeframe: string = '30d', filters?: string) {
    return PlatformAnalyticsService.getAnalytics(category, timeframe, filters);
  }

  static async generateReport(reportConfig: any, generatedById: string) {
    return PlatformAnalyticsService.generateReport(reportConfig, generatedById);
  }

  static async exportData(format: string, filters?: string, exportedById?: string) {
    return PlatformAnalyticsService.exportData(format, filters, exportedById);
  }

  static async getSubscriptionAnalytics() {
    return PlatformAnalyticsService.getSubscriptionAnalytics();
  }

  static async getStatistics() {
    return PlatformAnalyticsService.getStatistics();
  }

  static async getTeachingAnalytics(period: string = '7d') {
    return PlatformAnalyticsService.getTeachingAnalytics(period);
  }

  static async calculateSuccessRate(startDate: Date) {
    return PlatformAnalyticsService.calculateSuccessRate(startDate);
  }

  static getStartDate(timeframe: string) {
    return PlatformAnalyticsService.getStartDate(timeframe);
  }

  static async getUserGrowthData(timeframe: string) {
    return PlatformAnalyticsService.getUserGrowthData(timeframe);
  }

  static calculateGrowthRate(growthDataOrPrevious: any[] | number, current?: number) {
    return PlatformAnalyticsService.calculateGrowthRate(growthDataOrPrevious, current);
  }

  // --- User & Manager Management ---
  static async getAllUsers(pagination: PaginationOptions, filters: UserFilters) {
    return UserManagementService.getAllUsers(pagination, filters);
  }

  static async getTutors(pagination: PaginationOptions, filters: UserFilters) {
    return UserManagementService.getTutors(pagination, filters);
  }

  static async getUserById(userId: string) {
    return UserManagementService.getUserById(userId);
  }

  static async getManagers(filters: ManagerFilters) {
    return UserManagementService.getManagers(filters);
  }

  static async createManager(managerData: any, createdById: string) {
    return UserManagementService.createManager(managerData, createdById);
  }

  static async updateManager(managerId: string, updateData: any, updatedById: string) {
    return UserManagementService.updateManager(managerId, updateData, updatedById);
  }

  static async deleteManager(managerId: string, deletedById: string) {
    return UserManagementService.deleteManager(managerId, deletedById);
  }

  // --- System Configuration & Moderation ---
  static async getReviewRequests(userId: string, userRole: string) {
    return SystemConfigurationService.getReviewRequests(userId, userRole);
  }

  static async handleReviewRequest(requestId: string, action: string, data: any) {
    return SystemConfigurationService.handleReviewRequest(requestId, action, data);
  }

  static async createSubscriptionPlan(planData: any) {
    return SystemConfigurationService.createSubscriptionPlan(planData);
  }

  static async getSubscriptionPlans() {
    return SystemConfigurationService.getSubscriptionPlans();
  }

  static async getSubscriptionPlanById(id: string) {
    return SystemConfigurationService.getSubscriptionPlanById(id);
  }

  static async updateSubscriptionPlan(id: string, updateData: any) {
    return SystemConfigurationService.updateSubscriptionPlan(id, updateData);
  }

  static async deleteSubscriptionPlan(id: string) {
    return SystemConfigurationService.deleteSubscriptionPlan(id);
  }

  static async getAudioSimulations(filters: any) {
    return SystemConfigurationService.getAudioSimulations(filters);
  }

  static async getAudioSimulation(id: string) {
    return SystemConfigurationService.getAudioSimulation(id);
  }

  static async createAudioSimulation(data: any) {
    return SystemConfigurationService.createAudioSimulation(data);
  }

  static async updateAudioSimulation(id: string, data: any) {
    return SystemConfigurationService.updateAudioSimulation(id, data);
  }

  static async deleteAudioSimulation(id: string) {
    return SystemConfigurationService.deleteAudioSimulation(id);
  }

  static async getImmigrationSimulations(filters: any) {
    return SystemConfigurationService.getImmigrationSimulations(filters);
  }

  static async getImmigrationSimulation(id: string) {
    return SystemConfigurationService.getImmigrationSimulation(id);
  }

  static async createImmigrationSimulation(data: any) {
    return SystemConfigurationService.createImmigrationSimulation(data);
  }

  static async updateImmigrationSimulation(id: string, data: any) {
    return SystemConfigurationService.updateImmigrationSimulation(id, data);
  }

  static async deleteImmigrationSimulation(id: string) {
    return SystemConfigurationService.deleteImmigrationSimulation(id);
  }
}
