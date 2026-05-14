import { logger } from '@shared/utils/logger';
import { prisma } from '@infrastructure/prisma/connection';
import { VapiVoiceManager, VoiceOption } from '../../infrastructure/vapi/VapiVoiceManager';
import { VapiPromptBuilder, VapiTool } from '../../infrastructure/vapi/VapiPromptBuilder';
import { VapiAssistantManager } from '../../infrastructure/vapi/VapiAssistantManager';
import { VapiCallManager } from '../../infrastructure/vapi/VapiCallManager';
import { VapiWebhookHandler } from '../../infrastructure/vapi/VapiWebhookHandler';
import { VapiEvaluationService } from '../../infrastructure/vapi/VapiEvaluationService';
import { VapiClientWrapper } from '../../infrastructure/vapi/VapiClientWrapper';

export interface VapiCall {
  id: string;
  callId: string;
  status: string;
  transcript?: string;
  transcriptUrl?: string;
  endedAt?: Date;
  startedAt?: Date;
  duration?: number;
  metadata?: any;
}

/**
 * VapiService (The Facade / Module 8)
 * 
 * Provides a clean domain-level API for Vapi interactions.
 * Unified entry point for all 7 underlying infrastructure modules.
 */
export class VapiService {
  private client: VapiClientWrapper;
  private callManager: VapiCallManager;

  constructor() {
    this.client = new VapiClientWrapper();
    this.callManager = new VapiCallManager(this.client);
  }

  // --- CONFIGURATION & METADATA ---
  public getPublicKey(): string {
    return process.env.VAPI_PUBLIC_KEY || 'cb1632e0-6256-45c2-93ca-798072bba18d';
  }

  public getVoiceOptions(): VoiceOption[] {
    return VapiVoiceManager.getVoiceOptions();
  }

  public getVoiceById(voiceId: string): VoiceOption | undefined {
    return VapiVoiceManager.getVoiceById(voiceId);
  }

  // --- ASSISTANT CREATION ---
  public async createFrenchAssistant(voicePreference: string, questionsData: any): Promise<any> {
    const voice = this.getVoiceById(voicePreference);
    if (!voice) throw new Error(`Voice ${voicePreference} not found`);

    const assistantId = VapiAssistantManager.getTemplateAssistantId(voice.id) ||
      VapiAssistantManager.getCachedAssistantId(voice.id);

    if (assistantId) {
      logger.info(`[VapiService] Using cached assistant ${assistantId}`);
      return { id: assistantId };
    }

    const config = VapiPromptBuilder.getVoiceSimulationConfig(questionsData);
    const assistantResponse = await this.client.post('/assistant', {
      name: `Tutor-${voice.name}`,
      voice: voice.voiceSettings,
      model: {
        provider: 'openai',
        model: 'gpt-4o',
        messages: [{ role: 'system', content: config.systemPrompt }],
        tools: config.tools
      },
      firstMessage: `Bonjour ! Je suis ${voice.name}, votre examinatrice.`,
      transcriber: VapiVoiceManager.getTranscriberConfig('fr', voice.accent),
      silenceTimeoutSeconds: 600
    });

    const assistant = assistantResponse.data;
    VapiAssistantManager.setCachedAssistantId(voice.id, assistant.id);
    return assistant;
  }

  public async createImmigrationAssistant(
    voiceId: string,
    country: string,
    type: string,
    questionsData: any,
    language: string = 'fr'
  ): Promise<any> {
    const questions = questionsData?.byLevel?.B1 || questionsData || [];
    const config = VapiPromptBuilder.getImmigrationAssistantConfig(country, type, questions);

    const voice = this.getVoiceById(voiceId) || VapiVoiceManager.getVoiceOptions()[0];
    const assistantResponse = await this.client.post('/assistant', {
      name: `Immigration-Agent-${country}`,
      voice: voice.voiceSettings,
      model: {
        provider: 'openai',
        model: 'gpt-4o',
        messages: [{ role: 'system', content: config.systemPrompt }],
        tools: config.tools
      },
      transcriber: VapiVoiceManager.getTranscriberConfig(language, voice.accent),
      silenceTimeoutSeconds: 600
    });

    return assistantResponse.data;
  }

  // --- CALL OPERATIONS ---
  public async startWebCall(
    simulationId: string,
    assistantId: string,
    type: 'voice' | 'immigration',
    language: string = 'fr',
    overrides: any = {},
    userId?: string
  ): Promise<VapiCall> {
    const result = await this.callManager.startWebCall(simulationId, assistantId, type, userId);
    return {
      id: result.callId,
      callId: result.callId,
      status: 'queued',
      metadata: { ...overrides, simulationId, type }
    };
  }

  public async trackWebCall(data: any) {
    return this.callManager.trackWebCall(data);
  }

  public async endCall(callId: string): Promise<void> {
    await this.callManager.endCall(callId);
  }

  // --- WEBHOOKS & EVALUATION ---
  public async handleWebhook(payload: any) {
    return VapiWebhookHandler.handleWebhook(payload);
  }

  public async processCallResults(callId: string, simulationId: string, preloadedData?: any): Promise<any> {
    return VapiEvaluationService.evaluateCall(callId, 'voice', {
      preloadedTranscript: preloadedData?.transcript,
      simulationId
    });
  }

  public async processImmigrationCallResults(callId: string, simulationId: string, preloadedData?: any): Promise<any> {
    return VapiEvaluationService.evaluateCall(callId, 'immigration', {
      preloadedTranscript: preloadedData?.transcript,
      simulationId
    });
  }

  // --- BACKWARD COMPATIBILITY HELPERS ---
  public getVoiceSimulationConfig(questionsData: any) {
    return VapiPromptBuilder.getVoiceSimulationConfig(questionsData);
  }

  public async getProgressiveQuestions(): Promise<any> {
    // QuestionBank stores questions inline as JSON in `extractedQuestions`.
    // There is NO `questions` relation on the model, so we must read the JSON field.
    const questionBanks = await prisma.questionBank.findMany({
      where: { isActive: true },
      take: 10
    });

    const questions: any[] = questionBanks.flatMap((qb: any) => {
      const raw = qb.extractedQuestions;
      if (!raw) return [];
      // extractedQuestions may be an array, or an object like { questions: [...] }
      if (Array.isArray(raw)) return raw;
      if (Array.isArray(raw?.questions)) return raw.questions;
      return [];
    });

    return {
      personalInfo: questions.filter(q => (q as any)?.category === 'PERSONAL'),
      byLevel: {
        A1: questions.filter(q => (q as any)?.level === 'A1'),
        A2: questions.filter(q => (q as any)?.level === 'A2'),
        B1: questions.filter(q => (q as any)?.level === 'B1'),
        B2: questions.filter(q => (q as any)?.level === 'B2'),
        C1: questions.filter(q => (q as any)?.level === 'C1'),
        C2: questions.filter(q => (q as any)?.level === 'C2')
      },
      byCategory: {}
    };
  }

  public async getRandomQuestions(level: string, count: number): Promise<any[]> {
    const qb: any = await prisma.questionBank.findFirst({
      where: { level: level as any, isActive: true }
    });
    if (!qb) return [];
    const raw = qb.extractedQuestions;
    const list: any[] = Array.isArray(raw)
      ? raw
      : (Array.isArray(raw?.questions) ? raw.questions : []);
    return list.slice(0, count);
  }
}

const vapiService = new VapiService();
export default vapiService;
