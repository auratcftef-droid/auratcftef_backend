import { prisma } from '@infrastructure/prisma/connection';
import cron from 'node-cron';
import { BaseSimulationService } from './simulations/BaseSimulationService';
import { Language } from './I18nService';
import { VoiceSessionManager } from './simulations/voice/VoiceSessionManager';
import { VoiceSimulationBooking, BookingRequest } from './simulations/voice/VoiceSimulationBooking';
import { VoiceSimulationFlow } from './simulations/voice/VoiceSimulationFlow';
import { VoiceSimulationHistory } from './simulations/voice/VoiceSimulationHistory';
import { VoiceSimulationAI } from './simulations/voice/VoiceSimulationAI';
import { VoiceSimulationEmail } from './simulations/voice/VoiceSimulationEmail';

class VoiceSimulationService extends BaseSimulationService {
  protected get delegate() { return prisma.voiceSimulation; }
  protected get simulationType() { return 'voice' as const; }

  protected invalidateCache(userId: string): void {
    VoiceSessionManager.invalidateUserSimulationCache(userId);
  }

  constructor() {
    super();
    this.initializeCronJobs();
    VoiceSessionManager.loadSessionsFromDisk().catch(err => console.error('Failed to load sessions:', err));
  }

  // --- BOOKING OPERATIONS ---
  async bookSimulation(request: BookingRequest, language: Language = 'fr') {
    return VoiceSimulationBooking.bookSimulation(request, language);
  }

  async findAvailableSlots(startDate: Date, endDate: Date) {
    return VoiceSimulationBooking.findAvailableSlots(startDate, endDate);
  }

  protected async isSlotAvailable(date: Date) {
    return VoiceSimulationBooking.isSlotAvailable(date);
  }

  // --- SESSION FLOW ---
  async startSimulation(simulationId: string) {
    return VoiceSimulationFlow.startSimulation(simulationId);
  }

  async endSimulation(simulationId: string, callIdOverride?: string, clientTranscript?: string) {
    return VoiceSimulationFlow.endSimulation(simulationId, callIdOverride, clientTranscript);
  }

  async updateCallId(simulationId: string, userId: string | null, callId: string, allowWithoutUser = false) {
    return VoiceSimulationFlow.updateCallId(simulationId, userId, callId, allowWithoutUser);
  }

  getActiveSession(simulationId: string) {
    return VoiceSessionManager.getSession(simulationId) ?? null;
  }

  // --- HISTORY & STATS ---
  async getSimulation(simulationId: string, userId: string) {
    return VoiceSimulationHistory.getSimulation(simulationId, userId);
  }

  async getUserSimulations(userId: string) {
    return VoiceSimulationHistory.getUserSimulations(userId);
  }

  override async getMonthlySimulationCount(userId: string) {
    return VoiceSimulationHistory.getMonthlySimulationCount(userId);
  }

  // --- VAPI / AI FUNCTION CALLS ---
  async handleFetchNextQuestion(simulationId: string, level: string, category?: string, excludeQuestionIds: string[] = [], callId?: string) {
    return VoiceSimulationAI.handleFetchNextQuestion(simulationId, level, category, excludeQuestionIds, callId);
  }

  async handleStoreQuestionResponse(simulationId: string, questionId: string, qText: string, qLevel: string, qCat: string | undefined, studentResp: string, ts?: string, callId?: string) {
    return VoiceSimulationAI.handleStoreQuestionResponse(simulationId, questionId, qText, qLevel, qCat, studentResp, ts, callId);
  }

  async handleAnalyzeResponse(simulationId: string, questionId: string, studentResp: string, qLevel: string, context?: string, callId?: string) {
    return VoiceSimulationAI.handleAnalyzeResponse(simulationId, questionId, studentResp, qLevel, context, callId);
  }

  async handleGetNextDifficultyLevel(simulationId: string, currentLevel: string, scores: any, callId?: string) {
    return VoiceSimulationAI.handleGetNextDifficultyLevel(simulationId, currentLevel, scores, callId);
  }

  async handleGetQuestionCount(simulationId: string, callId?: string) {
    return VoiceSimulationAI.handleGetQuestionCount(simulationId, callId);
  }

  async analyzeResponseRealTime(studentResp: string, qLevel: string, context?: string) {
    return VoiceSimulationAI.analyzeResponseRealTime(studentResp, qLevel, context);
  }

  // --- EMAIL DISPATCH ---
  protected async sendCancellationEmail(simulation: any, language: Language) {
    return VoiceSimulationEmail.sendCancellationEmail(simulation, language);
  }

  protected async sendReschedulingEmail(simulation: any, language: Language) {
    return VoiceSimulationEmail.sendReschedulingEmail(simulation, language);
  }

  // --- INTERNAL LOGIC ---
  private initializeCronJobs(): void {
    cron.schedule('*/5 * * * *', async () => {
      try {
        const thirtyMinFromNow = new Date();
        thirtyMinFromNow.setMinutes(thirtyMinFromNow.getMinutes() + 30);
        const upcoming = await prisma.voiceSimulation.findMany({
          where: { scheduledDate: { lte: thirtyMinFromNow, gte: new Date() }, status: 'SCHEDULED', notificationSent: false }
        });
        for (const sim of upcoming) {
          const user = await prisma.user.findUnique({ where: { id: sim.userId }, select: { firstName: true, email: true } });
          if (user) await VoiceSimulationEmail.sendReminderEmail({ ...sim, user });
          await prisma.voiceSimulation.update({ where: { id: sim.id }, data: { notificationSent: true } });
        }
      } catch (e) {
        console.error('Reminder cron error:', e);
      }
    });

    cron.schedule('0 * * * *', async () => { await this.markExpiredSessions(); });
    this.markExpiredSessions().catch(e => console.error('Startup expiry check error:', e));
  }
}

export default new VoiceSimulationService();
