import { TestCreationService } from './test/TestCreationService';
import { TestAttemptService } from './test/TestAttemptService';
import { TestAnalyticsService } from './test/TestAnalyticsService';
import { CreateTestRequest, SubmitTestRequest, PaginationParams, FilterParams } from '@shared/types';
import { UserRole } from '@prisma/client';

/**
 * Facade class that delegates to the new modular Test Services.
 * This ensures backwards compatibility with existing controllers.
 */
export class TestService {
  // --- Creation & Management ---
  static async createTest(testData: CreateTestRequest, createdById: string, creatorRole: UserRole) {
    return TestCreationService.createTest(testData, createdById, creatorRole);
  }

  static async createTestWithQuestions(testData: CreateTestRequest, questionsData: any[], createdById: string, creatorRole: UserRole) {
    return TestCreationService.createTestWithQuestions(testData, questionsData, createdById, creatorRole);
  }

  static async getTestById(testId: string, userId?: string) {
    return TestCreationService.getTestById(testId, userId);
  }

  static async getAllTests(pagination: PaginationParams, filters: FilterParams, userId?: string) {
    return TestCreationService.getAllTests(pagination, filters, userId);
  }

  static async addQuestionsToTest(testId: string, questions: any[], userId: string) {
    return TestCreationService.addQuestionsToTest(testId, questions, userId);
  }

  static async getTestQuestions(testId: string, userId: string) {
    return TestCreationService.getTestQuestions(testId, userId);
  }

  static async updateTestQuestion(testId: string, questionId: string, questionData: any, userId: string) {
    return TestCreationService.updateTestQuestion(testId, questionId, questionData, userId);
  }

  static async deleteTestQuestion(testId: string, questionId: string, userId: string) {
    return TestCreationService.deleteTestQuestion(testId, questionId, userId);
  }

  static async deleteTest(testId: string, userId: string, userRole: UserRole) {
    return TestCreationService.deleteTest(testId, userId, userRole);
  }

  // --- Attempts & Submissions ---
  static async startTest(testId: string, userId: string) {
    return TestAttemptService.startTest(testId, userId);
  }

  static async submitTest(submitData: SubmitTestRequest, userId: string) {
    return TestAttemptService.submitTest(submitData, userId);
  }

  // --- Analytics & Statistics ---
  static async getUserTestAttempts(userId: string, pagination: PaginationParams) {
    return TestAnalyticsService.getUserTestAttempts(userId, pagination);
  }

  static async getUserTestHistory(userId: string, filters?: any) {
    return TestAnalyticsService.getUserTestHistory(userId, filters);
  }

  static async getTestResults(testId: string, userId: string) {
    return TestAnalyticsService.getTestResults(testId, userId);
  }

  static async getTestAnalysis(attemptId: string, userId: string) {
    return TestAnalyticsService.getTestAnalysis(attemptId, userId);
  }
}
