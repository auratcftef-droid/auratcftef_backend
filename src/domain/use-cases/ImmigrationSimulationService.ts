import { prisma } from '@infrastructure/prisma/connection';
import { BaseSimulationService } from './simulations/BaseSimulationService';
import { Language } from './I18nService';
import { ImmigrationScenarioService } from './simulations/immigration/ImmigrationScenarioService';
import { ImmigrationSessionManager } from './simulations/immigration/ImmigrationSessionManager';
import { ImmigrationInterviewFlow } from './simulations/immigration/ImmigrationInterviewFlow';
import { ImmigrationHistory } from './simulations/immigration/ImmigrationHistory';
import { ImmigrationAI } from './simulations/immigration/ImmigrationAI';
import { ImmigrationEmail } from './simulations/immigration/ImmigrationEmail';

class ImmigrationSimulationService extends BaseSimulationService {
  protected get delegate() { return prisma.immigrationSimulation; }
  protected get simulationType() { return 'immigration' as const; }

  protected invalidateCache(userId: string): void {
    const { cacheService } = require('./CacheService');
    cacheService.delete(`immigration-simulations:${userId}`);
    cacheService.delete(`immigration-dashboard:${userId}`);
  }

  async isSlotAvailable(date: Date) { return true; }

  // --- SCENARIO & BOOKING ---
  getAvailableScenarios() {
    return ImmigrationScenarioService.getAvailableScenarios();
  }

  async createImmigrationSession(userId: string, data: any) {
    return ImmigrationInterviewFlow.createSession(userId, data);
  }

  // --- INTERVIEW FLOW ---
  async startSession(sessionId: string, userId: string) {
    return ImmigrationInterviewFlow.startSession(sessionId, userId);
  }

  async processResponse(sessionId: string, userId: string, data: any) {
    return ImmigrationInterviewFlow.processResponse(sessionId, userId, data);
  }

  async completeSession(sessionId: string, userId: string, callIdOverride?: string, transcript?: string) {
    return ImmigrationInterviewFlow.completeSession(sessionId, userId, callIdOverride, transcript);
  }

  async updateCallId(sessionId: string, userId: string | null, callId: string) {
    return ImmigrationInterviewFlow.updateCallId(sessionId, userId, callId);
  }

  getActiveSession(sessionId: string) {
    return ImmigrationSessionManager.getSession(sessionId) ?? null;
  }

  // --- HISTORY & STATS ---
  async getUserSimulations(userId: string) {
    return ImmigrationHistory.getUserSimulations(userId);
  }

  async getSession(sessionId: string, userId: string) {
    return ImmigrationHistory.getSession(sessionId, userId);
  }

  override async getMonthlySimulationCount(userId: string) {
    return ImmigrationHistory.getMonthlySimulationCount(userId);
  }

  // --- AI ANALYSIS (Exposed if needed) ---
  async analyzeResponse(question: any, userResponse: string, level: string) {
    return ImmigrationAI.analyzeResponse(question, userResponse, level);
  }

  // --- EMAIL DISPATCH ---
  protected async sendCancellationEmail(simulation: any, language: Language) {
    return ImmigrationEmail.sendCancellationEmail(simulation, language);
  }

  protected async sendReschedulingEmail(simulation: any, language: Language) {
    return ImmigrationEmail.sendReschedulingEmail(simulation, language);
  }
}

export default new ImmigrationSimulationService();
