import { prisma } from '@infrastructure/prisma/connection';
import fs from 'fs';
import path from 'path';
// FIXED: Re-enabled VAPI service
import vapiService from './VapiService';
import { EmailService } from './EmailService';
import { cacheService } from './CacheService';
import I18nService, { Language } from './I18nService';
import TemporaryTokenService from './TemporaryTokenService';
import cron from 'node-cron';
import axios from 'axios';
const mistralApiManager = require('@shared/utils/mistralApiManager');

interface BookingRequest {
  userId: string;
  bookingType: 'MANUAL' | 'AUTO';
  preferredDates?: Date[];
  voicePreference?: string; // Now accepts voice IDs like 'france_male_1', 'quebec_female_1', etc.
}

interface SimulationSession {
  simulationId: string;
  userId: string;
  assistantId: string;
  callId?: string;
  voiceId?: string;
  status?: 'INITIALIZED' | 'ACTIVE' | 'COMPLETED';
  askedQuestions: Map<string, any>; // Track questions asked: questionId -> question data
  questionResponses: Map<string, any>; // Track responses: questionId -> {question, response, analysis}
  currentLevel: string; // Current difficulty level (A1, A2, B1, B2)
  questionCount: number; // Number of questions asked
  performanceScores: {
    fluency: number[];
    grammar: number[];
    vocabulary: number[];
    pronunciation: number[];
    coherence: number[];
  };
  startTime: Date;
  lastPersistedAt?: Date;
}

class VoiceSimulationService {
  // DEPRECATED: Disk cache - kept as fallback only. Prisma is now the source of truth.
  private readonly sessionCacheFile = path.join(process.cwd(), '.cache', 'voice-sessions.json');
  activeSessions: Map<string, SimulationSession> = new Map(); // Made public for cleanup access (fallback only)

  constructor() {
    this.initializeCronJobs();
  }

  private invalidateUserSimulationCache(userId?: string | null) {
    try {
      if (!userId) {
        return;
      }
      const cacheKey = `voice-simulations:${userId}`;
      const hadEntry = !!cacheService.get(cacheKey);
      cacheService.delete(cacheKey);
      if (hadEntry) {
        console.log('🧹 Cache invalidated for user voice simulations:', userId);
      }
    } catch (error) {
      console.warn('⚠️ Failed to invalidate voice simulation cache for user:', userId, error);
    }
  }

  private buildSessionFromPrisma(simulationId: string, prismaSession: any): SimulationSession {
    const questionState = prismaSession?.question_state || {};
    const askedQuestions = new Map<string, any>();
    (questionState.askedQuestions || []).forEach((item: any) => {
      if (item?.questionId) {
        askedQuestions.set(item.questionId, item);
      }
    });

    const questionResponses = new Map<string, any>();
    (questionState.responses || []).forEach((item: any) => {
      if (item?.questionId) {
        questionResponses.set(item.questionId, item);
      }
    });

    const performanceScores = questionState.performanceScores || {
      fluency: [],
      grammar: [],
      vocabulary: [],
      pronunciation: [],
      coherence: []
    };

    return {
      simulationId,
      userId: '',
      assistantId: prismaSession?.vapi_assistant_id,
      callId: prismaSession?.callId,
      voiceId: questionState.voiceId,
      status: 'ACTIVE',
      askedQuestions,
      questionResponses,
      currentLevel: questionState.currentLevel || 'A1',
      questionCount: questionState.questionCount || askedQuestions.size || 0,
      performanceScores: {
        fluency: performanceScores.fluency || [],
        grammar: performanceScores.grammar || [],
        vocabulary: performanceScores.vocabulary || [],
        pronunciation: performanceScores.pronunciation || [],
        coherence: performanceScores.coherence || []
      },
      startTime: prismaSession?.created_at ? new Date(prismaSession.created_at) : new Date(),
      lastPersistedAt: prismaSession?.updated_at ? new Date(prismaSession.updated_at) : new Date()
    };
  }

  private async loadSessionState(simulationId: string, callId?: string) {
    let prismaSession: any = null;
    if (callId) {
      try {
        prismaSession = await prisma.vapiActiveSession.findFirst({
          where: { callId: callId }
        });
      } catch (error: any) {
        console.warn('⚠️ Failed to load session from Prisma:', error.message);
      }
    }

    let session: SimulationSession | undefined;
    if (prismaSession) {
      session = this.buildSessionFromPrisma(simulationId, prismaSession);
    } else {
      session = this.activeSessions.get(simulationId);
    }

    return { session, prismaSession };
  }

  private serializeSessionForCache(session: SimulationSession) {
    return {
      simulationId: session.simulationId,
      userId: session.userId,
      assistantId: session.assistantId,
      callId: session.callId,
      voiceId: session.voiceId,
      status: session.status || 'ACTIVE',
      currentLevel: session.currentLevel,
      questionCount: session.questionCount,
      performanceScores: session.performanceScores,
      startTime: session.startTime?.toISOString(),
      lastPersistedAt: (session.lastPersistedAt || new Date()).toISOString(),
      askedQuestions: Array.from(session.askedQuestions.entries()).map(([questionId, payload]) => ({
        questionId,
        ...payload
      })),
      questionResponses: Array.from(session.questionResponses.entries()).map(([questionId, payload]) => ({
        questionId,
        ...payload
      }))
    };
  }

  private hydrateSessionFromCache(record: any): SimulationSession | null {
    if (!record?.simulationId || !record?.assistantId || !record?.userId) {
      return null;
    }

    const askedQuestions = new Map<string, any>();
    (record.askedQuestions || []).forEach((item: any) => {
      const questionId = item?.questionId || item?.id;
      if (questionId) {
        askedQuestions.set(questionId, item);
      }
    });

    const questionResponses = new Map<string, any>();
    (record.questionResponses || []).forEach((item: any) => {
      const questionId = item?.questionId || item?.id;
      if (questionId) {
        questionResponses.set(questionId, item);
      }
    });

    return {
      simulationId: record.simulationId,
      userId: record.userId,
      assistantId: record.assistantId,
      callId: record.callId,
      status: record.status || 'ACTIVE',
      askedQuestions,
      questionResponses,
      currentLevel: record.currentLevel || 'A1',
      questionCount: record.questionCount || askedQuestions.size || 0,
      voiceId: record.voiceId,
      performanceScores: record.performanceScores || {
        fluency: [],
        grammar: [],
        vocabulary: [],
        pronunciation: [],
        coherence: []
      },
      startTime: record.startTime ? new Date(record.startTime) : new Date(),
      lastPersistedAt: record.lastPersistedAt ? new Date(record.lastPersistedAt) : new Date()
    };
  }

  private persistSessionsToDisk() {
    try {
      const cacheDir = path.dirname(this.sessionCacheFile);
      if (!fs.existsSync(cacheDir)) {
        fs.mkdirSync(cacheDir, { recursive: true });
      }

      const payload = Array.from(this.activeSessions.values()).map(session =>
        this.serializeSessionForCache(session)
      );

      fs.writeFileSync(
        this.sessionCacheFile,
        JSON.stringify({ sessions: payload }, null, 2),
        'utf-8'
      );
    } catch (error) {
      console.warn('⚠️ Unable to persist voice simulation sessions to disk:', error?.message || error);
    }
  }

  private loadSessionsFromDisk() {
    try {
      if (!fs.existsSync(this.sessionCacheFile)) {
        return;
      }

      const raw = fs.readFileSync(this.sessionCacheFile, 'utf-8');
      const parsed = JSON.parse(raw);
      (parsed?.sessions || []).forEach((record: any) => {
        const session = this.hydrateSessionFromCache(record);
        if (session) {
          this.activeSessions.set(session.simulationId, session);
        }
      });

      if ((parsed?.sessions || []).length > 0) {
        console.log(`♻️ Restored ${parsed.sessions.length} active voice simulation session(s) from disk cache`);
      }
    } catch (error) {
      console.warn('⚠️ Unable to restore voice simulation sessions from disk:', error?.message || error);
    }
  }

  // Update real VAPI call ID once frontend starts the session
  async updateCallId(
    simulationId: string,
    userId: string | null,
    callId: string,
    allowWithoutUser: boolean = false
  ) {
    try {
      // Validate callId format - reject fake IDs
      if (callId.startsWith('web-call-')) {
        throw new Error('Invalid callId format: cannot accept placeholder ID');
      }

      // Vapi uses UUID format for web calls (e.g., "019a9a64-b0cd-7224-986b-285af959b77a")
      // Accept UUID format (36 chars with dashes) OR legacy call_ prefix format
      const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(callId);
      const isLegacyFormat = callId.startsWith('call_');

      if (!isUUID && !isLegacyFormat) {
        throw new Error(
          `Invalid callId format: expected UUID (e.g., "019a9a64-...") or "call_..." but got "${callId.substring(0, 20)}...". ` +
          'This indicates the callId was not properly captured from Vapi.'
        );
      }

      const whereClause: any = { id: simulationId };
      if (userId) {
        whereClause.userId = userId;
      }

      const simulation = await prisma.voiceSimulation.findFirst({
        where: whereClause
      });

      if (!simulation || (!userId && !allowWithoutUser)) {
        throw new Error('Simulation not found or access denied');
      }

      const previousCallId = simulation.vapiSessionId;
      const existingQuestionsData = (simulation.questionsData as any) || {};
      const storedVoiceId = existingQuestionsData.voiceId;
      const updateResult = await prisma.voiceSimulation.update({
        where: { id: simulationId },
        data: {
          vapiSessionId: callId
        }
      });

      // Verify update succeeded
      if (updateResult.vapiSessionId !== callId) {
        throw new Error('Database update failed: callId not persisted correctly');
      }

      // SERVER-DRIVEN TRACKING FIX: Update existing Prisma records with real callId
      // Find placeholder record by simulationId and update it
      try {
        const resolveAssistantId = (): string | undefined => {
          if (storedVoiceId) {
            const voiceOption = vapiService.getVoiceById(storedVoiceId);
            if (voiceOption?.assistantId) {
              return voiceOption.assistantId;
            }
          }
          const fallbackGender = (simulation.voicePreference || 'FEMALE') as 'MALE' | 'FEMALE';
          const fallbackVoice = vapiService
            .getVoiceOptions()
            .find(option => option.id === storedVoiceId || option.gender === fallbackGender);
          return fallbackVoice?.assistantId;
        };

        const assistantId = resolveAssistantId();

        if (previousCallId && previousCallId.startsWith('web-call-')) {
          const existingCall = await prisma.vapiCall.findFirst({
            where: { callId: previousCallId }
          });
          let existingMetadata: Record<string, any> = {};
          if (existingCall?.metadata && typeof existingCall.metadata === 'object' && !Array.isArray(existingCall.metadata)) {
            existingMetadata = existingCall.metadata as Record<string, any>;
          }

          await prisma.vapiCall.updateMany({
            where: {
              callId: previousCallId
            },
            data: {
              callId: callId,
              status: 'in-progress',
              metadata: {
                ...existingMetadata,
                simulationId,
                simulationType: 'voice',
                userId,
                voicePreference: updateResult.voicePreference,
                voiceId: storedVoiceId,
                isPlaceholder: false
              }
            }
          });

          await prisma.vapiActiveSession.updateMany({
            where: { callId: previousCallId },
            data: { callId: callId }
          });

          console.log(`✅ Updated Prisma records with real callId: ${callId} (was ${previousCallId})`);
        } else if (assistantId) {
          await vapiService.trackWebCall({
            vapiCallId: callId,
            assistantId,
            simulationId,
            simulationType: 'voice',
            metadata: {
              userId,
              voicePreference: updateResult.voicePreference,
              voiceId: storedVoiceId
            }
          });
          console.log(`✅ Created new Prisma records for call: ${callId}`);
        } else {
          console.warn('⚠️ Unable to determine assistantId when tracking callId update - skipping Prisma tracking');
        }
      } catch (trackError: any) {
        // Don't fail the update if tracking fails - log and continue
        console.error('⚠️ Failed to update Prisma records (non-fatal):', trackError.message);
      }

      // DEPRECATED: In-memory cache update - Prisma is now primary storage
      const session = this.activeSessions.get(simulationId);
      if (session) {
        session.callId = callId;
        this.activeSessions.set(simulationId, session);
        // this.persistSessionsToDisk(); // Deprecated - Prisma is source of truth
      }

      return { simulationId, callId };
    } catch (error: any) {
      console.error('❌ Error updating VAPI callId:', error);
      throw error;
    }
  }

  // Book a voice simulation
  async bookSimulation(request: BookingRequest, language: Language = 'fr'): Promise<any> {
    try {
      // STRICT LIMIT ENFORCEMENT: Check simulation limit before creating
      const { checkSimulationLimit } = await import('./SimulationLimitService');
      const limitCheck = await checkSimulationLimit(request.userId);

      if (!limitCheck.canCreate) {
        throw new Error(
          language === 'fr'
            ? limitCheck.error || `Vous avez atteint votre limite de simulations (${limitCheck.maxSimulations}). Veuillez attendre le prochain cycle de facturation.`
            : limitCheck.error || `You have reached your simulation limit (${limitCheck.maxSimulations}). Please wait for the next billing cycle.`
        );
      }

      // Determine the scheduled date based on booking type
      let assignedDate: Date;
      if (request.bookingType === 'MANUAL' && request.preferredDates && request.preferredDates.length > 0) {
        // For MANUAL booking, use the first preferred date
        assignedDate = new Date(request.preferredDates[0]);
        console.log('📅 Using MANUAL booking date:', assignedDate.toISOString());
      } else {
        // For AUTO booking, use current time for immediate access
        assignedDate = new Date();
        console.log('📅 Using AUTO booking date (current time):', assignedDate.toISOString());
      }

      // Create simulation booking (essential for tracking)
      const booking = await prisma.simulationBooking.create({
        data: {
          userId: request.userId,
          bookingType: request.bookingType || 'AUTO',
          preferredDates: request.preferredDates || [],
          assignedDate
        }
      });

      // Determine voice preference - use selected voice, saved preference, or random
      let voicePreference = request.voicePreference;

      if (!voicePreference) {
        // Try to load saved voice preference from user preferences
        const user = await prisma.user.findUnique({
          where: { id: request.userId },
          select: { preferences: true }
        });

        const preferences = (user?.preferences as any) || {};
        const savedVoicePreference = preferences?.voice?.voiceId;

        if (savedVoicePreference) {
          // Verify the saved voice still exists
          const availableVoices = vapiService.getVoiceOptions();
          const voiceExists = availableVoices.some(v => v.id === savedVoicePreference);

          if (voiceExists) {
            voicePreference = savedVoicePreference;
            console.log('✅ Using saved voice preference:', savedVoicePreference);
          }
        }

        // If still no preference, use random voice
        if (!voicePreference) {
          const availableVoices = vapiService.getVoiceOptions();
          const randomVoice = availableVoices[Math.floor(Math.random() * availableVoices.length)];
          voicePreference = randomVoice.id;
          console.log('🎲 Using random voice (no preference found):', voicePreference);
        }
      }

      // Extract gender from voice ID
      let voiceType: 'MALE' | 'FEMALE' = 'FEMALE'; // Default
      if (voicePreference) {
        const gender = voicePreference.toLowerCase().includes('male') ? 'MALE' : 'FEMALE';
        voiceType = gender;
      }

      // Store voice ID in questionsData for later use during simulation
      const questionsData = voicePreference ? { voiceId: voicePreference } : null;

      // Create voice simulation
      const simulation = await prisma.voiceSimulation.create({
        data: {
          userId: request.userId,
          scheduledDate: assignedDate,
          voicePreference: voiceType,
          questionsData: questionsData as any,
          status: 'SCHEDULED',
          duration: 300
        }
      });

      // Email sending (optional - can be async/non-blocking)
      try {
        const user = await prisma.user.findUnique({
          where: { id: simulation.userId },
          select: {
            firstName: true,
            lastName: true,
            email: true
          }
        });

        if (user) {
          // Send email asynchronously (don't block response)
          this.sendBookingConfirmation({ ...simulation, user }).catch(err => {
            console.error('Email sending failed (non-blocking):', err);
          });
        }
      } catch (emailError) {
        // Don't fail booking if email fails
        console.warn('Email sending error (non-blocking):', emailError);
      }

      // Ensure dashboards reflect the new booking immediately
      this.invalidateUserSimulationCache(request.userId);

      return {
        booking,
        simulation,
        message: 'Voice simulation booked successfully',
        voiceId: voicePreference
      };
    } catch (error: any) {
      console.error('❌ Error booking simulation:', {
        message: error?.message,
        code: error?.code,
        name: error?.name,
        stack: error?.stack,
        userId: request.userId,
        bookingType: request.bookingType,
        preferredDates: request.preferredDates
      });

      // Provide more detailed error message
      if (error?.code === 'P2002') {
        throw new Error('Une réservation existe déjà pour cette date et cette heure');
      }
      if (error?.code === 'P2003') {
        throw new Error('Données invalides pour la réservation');
      }
      if (error?.code === 'P2025') {
        throw new Error('Enregistrement non trouvé');
      }

      throw error;
    }
  }

  // Start a voice simulation session
  async startSimulation(simulationId: string): Promise<any> {
    try {
      // Use transaction to prevent race conditions
      const result = await prisma.$transaction(async (tx: typeof prisma) => {
        const simulation = await tx.voiceSimulation.findUnique({
          where: { id: simulationId }
        });

        if (!simulation) {
          throw new Error('Simulation not found');
        }

        const placeholderCallId = simulation.vapiSessionId && simulation.vapiSessionId.startsWith('web-call-')
          ? simulation.vapiSessionId
          : null;
        const hasRecoverableCall = !simulation.vapiSessionId || !!placeholderCallId;

        if (simulation.status === 'SCHEDULED') {
          const updatedSimulation = await tx.voiceSimulation.update({
            where: {
              id: simulationId,
              status: 'SCHEDULED'
            },
            data: {
              status: 'ACTIVE'
            }
          });

          if (!updatedSimulation) {
            throw new Error('Simulation was already started by another request');
          }

          return { simulation: updatedSimulation, resume: false, previousCallId: placeholderCallId };
        }

        if (simulation.status === 'ACTIVE' && hasRecoverableCall) {
          console.log('[VoiceSimulation] Simulation already ACTIVE but recoverable - allowing restart', {
            simulationId,
            vapiSessionId: simulation.vapiSessionId
          });
          return { simulation, resume: true, previousCallId: placeholderCallId };
        }

        throw new Error(`Simulation is not in scheduled status. Current status: ${simulation.status}`);
      }, {
        timeout: 10000,
        isolationLevel: 'Serializable'
      });

      const {
        simulation,
        resume: resumeExisting = false,
        previousCallId: previousPlaceholderCallId = null
      } = result;

      if (resumeExisting && previousPlaceholderCallId) {
        await prisma.vapiCall.deleteMany({ where: { callId: previousPlaceholderCallId } });
        await prisma.vapiActiveSession.deleteMany({ where: { callId: previousPlaceholderCallId } });
        this.activeSessions.delete(simulationId);
      }

      // Get progressive questions
      const progressiveQuestions = await vapiService.getProgressiveQuestions();

      // Determine voice ID
      let voiceId: string | undefined;
      if (simulation.questionsData && typeof simulation.questionsData === 'object') {
        const questionsData = simulation.questionsData as any;
        voiceId = questionsData.voiceId;
      }

      if (!voiceId || typeof voiceId !== 'string') {
        const availableVoices = vapiService.getVoiceOptions();
        const genderPreference = simulation.voicePreference || 'FEMALE';
        const matchingVoices = availableVoices.filter(v => v.gender === genderPreference);
        const voicesToChoose = matchingVoices.length > 0 ? matchingVoices : availableVoices;
        const randomVoice = voicesToChoose[Math.floor(Math.random() * voicesToChoose.length)];
        voiceId = randomVoice.id;
        console.log('[VoiceSimulation] Using random voice:', voiceId);
      }

      let selectedVoice = vapiService.getVoiceById(voiceId);

      // Legacy mapping
      if (!selectedVoice && voiceId) {
        const legacyMap: Record<string, string> = {
          'france_female_1': 'EXAVITQu4vr4xnSDxMaL',
          'france_male_1': 'pNInz6obpgDQGcFmaJgB',
          'france_female_2': 'EXAVITQu4vr4xnSDxMaL',
          'quebec_male_1': 'cjVigY5qzO86Huf0OWal',
          'quebec_male_2': 'JBFqnCBsd6RMkjVDRZzb',
          'quebec_female_1': 'XB0fDUnXU5powFXDhCwa',
          'belgium_male_1': 'CwhRBWXZGAHq8TQ4Fs17',
          'belgium_female_1': 'XB0fDUnXU5powFXDhCwa'
        };
        const mappedId = legacyMap[voiceId];
        if (mappedId) {
          selectedVoice = vapiService.getVoiceById(mappedId);
          if (selectedVoice) {
            voiceId = mappedId;
          }
        }
      }

      if (!selectedVoice) {
        const options = vapiService.getVoiceOptions();
        selectedVoice = options[0];
        voiceId = selectedVoice.id;
      }

      const questionsForStorage = {
        voiceId: voiceId || null,
        voiceName: selectedVoice.name || null,
        personalInfo: progressiveQuestions.personalInfo,
        byLevel: {
          A1: progressiveQuestions.byLevel.A1.slice(0, 10),
          A2: progressiveQuestions.byLevel.A2.slice(0, 10),
          B1: progressiveQuestions.byLevel.B1.slice(0, 10),
          B2: progressiveQuestions.byLevel.B2.slice(0, 10)
        },
        byCategory: Object.keys(progressiveQuestions.byCategory).reduce((acc, cat) => {
          acc[cat] = progressiveQuestions.byCategory[cat].slice(0, 10);
          return acc;
        }, {} as Record<string, any[]>)
      };

      let assistant;
      let call;
      try {
        const assistantId = selectedVoice.assistantId;
        if (!assistantId) {
          throw new Error(`No assistantId configured for voice: ${voiceId}`);
        }

        console.log('[VoiceSimulation] Starting VAPI call with assistant:', assistantId);

        // Validate assistant in VAPI
        try {
          const assistantResponse = await vapiService['axiosInstance'].get(`/assistant/${assistantId}`);
          if (!assistantResponse.data || !assistantResponse.data.id) {
            throw new Error(`Assistant ${assistantId} not found in VAPI`);
          }
        } catch (validationError: any) {
          throw new Error(`Assistant ${assistantId} validation failed: ${validationError.message}`);
        }

        assistant = { id: assistantId };
        const { systemPrompt, tools } = vapiService.getVoiceSimulationConfig(progressiveQuestions);

        const assistantOverrides = {
          model: {
            messages: [{ role: 'system', content: systemPrompt }],
            tools: tools,
            temperature: 0.7,
            maxTokens: 150
          },
          firstMessageMode: 'assistant-speaks-first-with-model-generated-message',
          silenceTimeoutSeconds: 60,
          maxDurationSeconds: 600,
          backgroundSound: 'off',
          backgroundDenoisingEnabled: true,
          transcriber: {
            provider: 'deepgram',
            model: 'nova-2',
            language: 'fr',
            smartFormat: true,
            endpointing: 300
          }
        };

        call = await vapiService.startWebCall(simulationId, assistantId, 'voice', 'fr', assistantOverrides);
        // console.log('✅ VAPI assistant created successfully:', assistant.id);

        // Start VAPI call with retry logic for rate limits
        // console.log('🎤 Starting VAPI voice simulation...');
        // call = await vapiService.startVoiceSimulation(simulationId, assistant.id!);
        // console.log('✅ VAPI voice simulation started successfully:', call.id);
      } catch (vapiError: any) {
        console.error('❌ VAPI Error Details:', {
          message: vapiError.message,
          stack: vapiError.stack,
          response: vapiError.response?.data,
          status: vapiError.response?.status,
          simulationId,
          voiceId
        });

        // If VAPI fails, revert simulation status to SCHEDULED
        await prisma.voiceSimulation.update({
          where: { id: simulationId },
          data: { status: 'SCHEDULED' }
        });

        // Re-throw with more context
        throw new Error(
          `🤖 Échec de création de l'assistant VAPI: ${vapiError.message || 'Erreur inconnue'}. ` +
          `Cela peut être dû à une limitation de taux. Veuillez réessayer dans un moment.`
        );
      }

      // Store session info with tracking
      const session: SimulationSession = {
        simulationId,
        userId: simulation.userId,
        assistantId: assistant.id!,
        callId: call.id,
        voiceId,
        askedQuestions: new Map(),
        questionResponses: new Map(),
        currentLevel: 'A1', // Start with A1
        questionCount: 0,
        performanceScores: {
          fluency: [],
          grammar: [],
          vocabulary: [],
          pronunciation: [],
          coherence: []
        },
        startTime: new Date()
      };

      this.activeSessions.set(simulationId, session);
      this.persistSessionsToDisk();

      // Update simulation with progressive questions data (status already ACTIVE from transaction)
      await prisma.voiceSimulation.update({
        where: { id: simulationId },
        data: {
          questionsData: questionsForStorage
          // Status is already ACTIVE from the transaction above
        }
      });

      return {
        simulation,
        call,
        assistant,
        questions: questionsForStorage,
        message: 'Voice simulation started successfully with progressive difficulty system'
      };
    } catch (error) {
      console.error('Error starting simulation:', error);
      throw error;
    }
  }

  // End a voice simulation session
  async endSimulation(simulationId: string, callIdOverride?: string, clientTranscript?: string): Promise<any> {
    try {
      console.log('[VoiceSimulation] endSimulation called:', { simulationId, callIdOverride });

      const simulation = await prisma.voiceSimulation.findUnique({
        where: { id: simulationId },
        select: { vapiSessionId: true }
      });

      if (!simulation) {
        throw new Error('Simulation not found');
      }

      const session = this.activeSessions.get(simulationId);
      let callId = callIdOverride || session?.callId || simulation.vapiSessionId;

      if (!callId) {
        console.warn('[VoiceSimulation] No callId found - using fallback results');
        const results = await this.generateFallbackResultsFromSession(simulationId, session);
        await this.sendResultsEmail(results);
        this.activeSessions.delete(simulationId);
        return { results, message: 'Completed with fallback (no callId)' };
      }

      if (callIdOverride && simulation.vapiSessionId !== callIdOverride) {
        await prisma.voiceSimulation.update({
          where: { id: simulationId },
          data: { vapiSessionId: callIdOverride }
        });
      }

      const isFakeId = callId.startsWith('web-call-');
      if (!isFakeId) {
        try {
          await vapiService.endCall(callId);
        } catch (e) {
          console.warn('[VoiceSimulation] Could not end VAPI call (might already be ended):', callId);
        }
      }

      let results;
      if (clientTranscript) {
        console.log('[VoiceSimulation] Using client transcript for fast analysis');
        results = await vapiService.processCallResults(callId, simulationId, {
          transcript: clientTranscript,
          id: callId,
          status: 'ended'
        });
      } else if (!isFakeId) {
        try {
          results = await vapiService.processCallResults(callId, simulationId);
        } catch (e) {
          console.warn('[VoiceSimulation] VAPI process results failed, using fallback');
          results = await this.generateFallbackResultsFromSession(simulationId, session);
        }
      } else {
        results = await this.generateFallbackResultsFromSession(simulationId, session);
      }

      this.activeSessions.delete(simulationId);
      await this.sendResultsEmail(results);

      return {
        results,
        message: 'Voice simulation completed'
      };
    } catch (error: any) {
      console.error('[VoiceSimulation] Global End Error:', error);
      throw error;
    }
  }

  private async generateFallbackResultsFromSession(
    simulationId: string,
    session?: SimulationSession | null
  ): Promise<any> {
    // FIX: If session is missing, try to load from Prisma
    if (!session) {
      console.log('⚠️ Session not in memory, loading from Prisma...');
      try {
        const simulation = await prisma.voiceSimulation.findUnique({
          where: { id: simulationId },
          select: { vapiSessionId: true }
        });

        if (simulation?.vapiSessionId && !simulation.vapiSessionId.startsWith('web-call-')) {
          const prismaSession = await prisma.vapiActiveSession.findFirst({
            where: { callId: simulation.vapiSessionId }
          });

          if (prismaSession) {
            session = this.buildSessionFromPrisma(simulationId, prismaSession);
            console.log('✅ Recovered session from Prisma');
          }
        }
      } catch (prismaError) {
        console.warn('⚠️ Failed to load session from Prisma:', prismaError);
      }
    }

    // If still no session, generate minimal results
    if (!session) {
      console.warn('⚠️ No session data available - generating minimal results');
      const minimalResults = {
        resultsData: {
          overallScore: 0,
          fluencyScore: 0,
          grammarScore: 0,
          vocabularyScore: 0,
          pronunciationScore: 0,
          coherenceScore: 0,
          questionCount: 0,
          strengths: [],
          weaknesses: [],
          recommendationsByCategory: {},
          comprehensiveFeedback: 'Simulation terminée. Les données de session ne sont pas disponibles.',
          fallback: true
        }
      };

      await prisma.voiceSimulation.update({
        where: { id: simulationId },
        data: {
          status: 'COMPLETED',
          aiEvaluationStatus: 'FAILED'
        }
      });

      return minimalResults;
    }

    const safeAverage = (scores: number[]) => {
      if (!scores || scores.length === 0) {
        return 50;
      }
      const total = scores.reduce((sum, value) => sum + value, 0);
      return Math.round(total / scores.length);
    };

    const fluencyScore = safeAverage(session.performanceScores.fluency);
    const grammarScore = safeAverage(session.performanceScores.grammar);
    const vocabularyScore = safeAverage(session.performanceScores.vocabulary);
    const pronunciationScore = safeAverage(session.performanceScores.pronunciation);
    const coherenceScore = safeAverage(session.performanceScores.coherence);

    const scoreValues = [fluencyScore, grammarScore, vocabularyScore, pronunciationScore, coherenceScore];
    const overallScore = Math.round(scoreValues.reduce((sum, value) => sum + value, 0) / scoreValues.length);

    const askedQuestions = Array.from(session.askedQuestions.values());
    const questionResponses = Array.from(session.questionResponses.values());

    const fallbackAnalysis = {
      overallScore,
      fluencyScore,
      grammarScore,
      vocabularyScore,
      pronunciationScore,
      coherenceScore,
      questionCount: session.questionCount,
      strengths: [],
      weaknesses: [],
      recommendationsByCategory: {},
      comprehensiveFeedback:
        'Analyse partielle basée sur les réponses enregistrées. Les données détaillées de Vapi sont indisponibles pour cet appel.',
      fallback: true
    };

    const updatedSimulation = await prisma.voiceSimulation.update({
      where: { id: simulationId },
      data: {
        status: 'COMPLETED',
        aiEvaluationStatus: 'FAILED',
        aiEvaluationCompletedAt: new Date(),
        resultsData: JSON.parse(JSON.stringify({
          fallback: true,
          fallbackReason: 'Missing Vapi call analysis',
          generatedAt: new Date().toISOString(),
          detailedAnalysis: fallbackAnalysis,
          askedQuestions,
          questionResponses
        })),
        overallScore: fallbackAnalysis.overallScore,
        fluencyScore: fallbackAnalysis.fluencyScore,
        grammarScore: fallbackAnalysis.grammarScore,
        vocabularyScore: fallbackAnalysis.vocabularyScore,
        pronunciationScore: fallbackAnalysis.pronunciationScore,
        coherenceScore: fallbackAnalysis.coherenceScore,
        feedback: fallbackAnalysis.comprehensiveFeedback
      }
    });

    this.activeSessions.delete(simulationId);
    return updatedSimulation;
  }

  // Get a specific simulation
  async getSimulation(simulationId: string, userId: string): Promise<any> {
    try {
      // CRITICAL: Validate userId is provided
      if (!userId) {
        console.error('❌ getSimulation called without userId:', {
          simulationId,
          userId
        });
        throw new Error('User ID is required to access simulation');
      }

      // First check if simulation exists at all (for better error messages)
      const simulationExists = await prisma.voiceSimulation.findUnique({
        where: { id: simulationId },
        select: { id: true, userId: true }
      });

      if (!simulationExists) {
        console.error('❌ Simulation not found in database:', {
          simulationId,
          userId
        });
        throw new Error('Simulation not found');
      }

      // CRITICAL: Check if userId matches - this ensures each student only sees their own results
      if (simulationExists.userId !== userId) {
        console.error('❌ SECURITY: User ID mismatch - Access denied:', {
          simulationId,
          simulationUserId: simulationExists.userId,
          requestUserId: userId,
          userIdType: typeof userId,
          simulationUserIdType: typeof simulationExists.userId,
          userIdsMatch: simulationExists.userId === userId
        });
        throw new Error('Access denied: This simulation belongs to a different user');
      }

      console.log('✅ User ID verified - simulation belongs to requesting user:', {
        simulationId,
        userId
      });

      // Now fetch the full simulation with all data
      const simulation = await prisma.voiceSimulation.findFirst({
        where: {
          id: simulationId,
          userId: userId
        },
        include: {
          aiFeedbacks: {
            orderBy: {
              createdAt: 'desc'
            },
            select: {
              id: true,
              aiScore: true,
              aiConfidence: true,
              overallFeedback: true,
              strengths: true,
              weaknesses: true,
              recommendations: true,
              status: true,
              createdAt: true,
              humanScore: true,
              humanFeedback: true
            }
          }
        }
      });

      if (!simulation) {
        throw new Error('Simulation not found or access denied');
      }

      return simulation;
    } catch (error) {
      console.error('Error getting simulation:', error);
      throw error;
    }
  }

  // Get user's simulation history
  async getUserSimulations(userId: string): Promise<any> {
    try {
      console.log('📋 getUserSimulations: Fetching simulations for user:', userId);

      // Fetch simulations ordered by scheduledDate, with createdAt as fallback
      // OPTIMIZATION: Select only necessary fields to reduce payload size
      const simulations = await prisma.voiceSimulation.findMany({
        where: { userId },
        orderBy: { scheduledDate: 'desc' },
        select: {
          id: true,
          userId: true,
          scheduledDate: true,
          voicePreference: true,
          status: true,
          duration: true,
          createdAt: true,
          updatedAt: true,
          // Scores
          overallScore: true,
          fluencyScore: true,
          grammarScore: true,
          vocabularyScore: true,
          pronunciationScore: true,
          coherenceScore: true,
          tensesScore: true,
          // Feedback
          feedback: true,
          detectedTenses: true,
          tenseErrors: true,
          // We need questionsData ONLY for voiceName, but it's heavy.
          // Strategy: We'll rely on voicePreference or generic names in the list to save bandwidth.
          // If absolutely needed, we could try to extract just the voice name if Prisma supported it easily.
          // For now, excluding it to solve the "loading time too long" issue.
          // questionsData: true, 

          aiFeedbacks: {
            orderBy: {
              createdAt: 'desc'
            },
            take: 1, // Only get the most recent feedback
            select: {
              id: true,
              aiScore: true,
              status: true,
              createdAt: true,
              // Exclude heavy text fields from list view if not needed
              // overallFeedback: true, 
              // strengths: true,
              // weaknesses: true,
              // recommendations: true
            }
          }
        }
      });

      // Sort by scheduledDate first, then by createdAt for items with null scheduledDate
      simulations.sort((a, b) => {
        const dateA = a.scheduledDate ? new Date(a.scheduledDate).getTime() : 0;
        const dateB = b.scheduledDate ? new Date(b.scheduledDate).getTime() : 0;

        if (dateA !== dateB) {
          return dateB - dateA; // Descending order
        }

        // If scheduledDate is the same or both null, sort by createdAt
        const createdA = new Date(a.createdAt).getTime();
        const createdB = new Date(b.createdAt).getTime();
        return createdB - createdA; // Descending order
      });

      console.log('📋 getUserSimulations: Found simulations:', {
        count: simulations.length,
        simulations: simulations.map((s: any) => ({
          id: s.id,
          scheduledDate: s.scheduledDate,
          status: s.status,
          createdAt: s.createdAt,
          hasFeedback: s.aiFeedbacks?.length > 0
        }))
      });

      const bookings = await prisma.simulationBooking.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' }
      });

      console.log('📋 getUserSimulations: Found bookings:', bookings.length);

      return {
        simulations,
        bookings,
        monthlyCount: await this.getMonthlySimulationCount(userId)
      };
    } catch (error) {
      console.error('❌ Error getting user simulations:', error);
      throw error;
    }
  }

  // Get next available time slot within 7 days
  private async getNextAvailableSlot(): Promise<Date> {
    const now = new Date();
    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(9, 0, 0, 0); // Start at 9 AM

    // Set 7-day limit
    const maxDate = new Date(now);
    maxDate.setDate(maxDate.getDate() + 7);
    maxDate.setHours(17, 0, 0, 0); // End at 5 PM on the 7th day

    // Find next available slot within 7 days
    let candidateDate = new Date(tomorrow);

    while (candidateDate <= maxDate) {
      // Skip weekends
      if (candidateDate.getDay() === 0 || candidateDate.getDay() === 6) {
        candidateDate.setDate(candidateDate.getDate() + 1);
        candidateDate.setHours(9, 0, 0, 0);
        continue;
      }

      // Check if slot is available (max 10 simulations per hour)
      const hourStart = new Date(candidateDate);
      const hourEnd = new Date(candidateDate);
      hourEnd.setHours(hourEnd.getHours() + 1);

      const existingCount = await prisma.voiceSimulation.count({
        where: {
          scheduledDate: {
            gte: hourStart,
            lt: hourEnd
          },
          status: {
            in: ['SCHEDULED', 'ACTIVE'] // Only count active bookings
          }
        }
      });

      if (existingCount < 10) {
        return candidateDate;
      }

      // Move to next hour
      candidateDate.setHours(candidateDate.getHours() + 1);

      // If past business hours (6 PM), move to next day
      if (candidateDate.getHours() >= 18) {
        candidateDate.setDate(candidateDate.getDate() + 1);
        candidateDate.setHours(9, 0, 0, 0);
      }
    }

    // If no slot found within 7 days, throw error
    throw new Error('Aucun créneau disponible dans les 7 prochains jours. Veuillez réessayer plus tard.');
  }

  // Find available slots for a specific date range (enhanced method)
  async findAvailableSlots(startDate: Date, endDate: Date): Promise<Date[]> {
    const availableSlots: Date[] = [];
    const currentDate = new Date(startDate);

    while (currentDate <= endDate) {
      // Skip weekends
      if (currentDate.getDay() === 0 || currentDate.getDay() === 6) {
        currentDate.setDate(currentDate.getDate() + 1);
        currentDate.setHours(9, 0, 0, 0);
        continue;
      }

      // Check each hour from 9 AM to 6 PM
      for (let hour = 9; hour < 18; hour++) {
        const slotTime = new Date(currentDate);
        slotTime.setHours(hour, 0, 0, 0);

        const hourStart = new Date(slotTime);
        const hourEnd = new Date(slotTime);
        hourEnd.setHours(hourEnd.getHours() + 1);

        const existingCount = await prisma.voiceSimulation.count({
          where: {
            scheduledDate: {
              gte: hourStart,
              lt: hourEnd
            },
            status: {
              in: ['SCHEDULED', 'ACTIVE']
            }
          }
        });

        if (existingCount < 10) {
          availableSlots.push(new Date(slotTime));
        }
      }

      currentDate.setDate(currentDate.getDate() + 1);
      currentDate.setHours(9, 0, 0, 0);
    }

    return availableSlots;
  }

  // Get monthly simulation count for user
  // IMPORTANT: Only count valid sessions (sessions with AIFeedback)
  // PRO/PREMIUM users: Maximum 2 feedbacks (2 valid sessions) per month
  private async getMonthlySimulationCount(userId: string): Promise<number> {
    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const endOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);

    // Count only valid sessions (sessions with AIFeedback)
    // Only count COMPLETED sessions with AI feedback - these are the only valid ones
    return await prisma.voiceSimulation.count({
      where: {
        userId,
        createdAt: {
          gte: startOfMonth,
          lte: endOfMonth
        },
        status: 'COMPLETED', // Only count completed simulations
        aiFeedbacks: {
          some: {} // Must have at least one AIFeedback to be valid
        }
      }
    });
  }

  // Send booking confirmation email with secure access link
  private async sendBookingConfirmation(simulation: any): Promise<void> {
    try {
      console.log('📧 Preparing to send booking confirmation email...', {
        simulationId: simulation.id,
        userEmail: simulation.user?.email,
        hasUser: !!simulation.user
      });

      if (!simulation.user || !simulation.user.email) {
        throw new Error('User email is missing - cannot send confirmation email');
      }

      // Générer un token temporaire sécurisé pour l'accès à la simulation
      // Token expires 2 minutes after simulation ends (when student/AI hangs up)
      let simulationUrl: string | undefined;
      try {
        const { default: TemporaryTokenService } = await import('./TemporaryTokenService');

        // Calculate estimated simulation end time (scheduledDate + duration)
        const scheduledDate = new Date(simulation.scheduledDate);
        const durationInSeconds = simulation.duration || 300; // 5 minutes default
        const estimatedEndTime = new Date(scheduledDate.getTime() + durationInSeconds * 1000);

        // Token should be valid until 2 minutes after simulation ends
        const now = new Date();
        const hoursUntilEstimatedEnd = Math.max(1, (estimatedEndTime.getTime() - now.getTime()) / (1000 * 60 * 60) + (2 / 60)); // Add 2 minutes buffer

        const temporaryToken = await TemporaryTokenService.generateToken(
          simulation.userId,
          simulation.id,
          'voice',
          hoursUntilEstimatedEnd
        );

        // Créer le lien d'accès sécurisé avec token
        simulationUrl = `${process.env.FRONTEND_URL || 'http://localhost:3000'}/simulation-vocale/${simulation.id}?token=${temporaryToken}`;
        console.log('✅ Temporary token generated for simulation access');
      } catch (tokenError: any) {
        console.warn('⚠️ Could not generate temporary token, using simple URL:', tokenError?.message);
        // Fallback to simple URL without token
        simulationUrl = `${process.env.FRONTEND_URL || 'http://localhost:3000'}/simulation-vocale/${simulation.id}`;
      }

      // Get actual voice name from voice ID stored in questionsData
      let voiceDisplayName = simulation.voicePreference === 'MALE' ? 'Voix masculine' : 'Voix féminine';
      if (simulation.questionsData && typeof simulation.questionsData === 'object') {
        const questionsData = simulation.questionsData as any;
        const voiceId = questionsData.voiceId;
        if (voiceId) {
          try {
            // Get voice name from vapiService
            // TEMP FIX: Disabled VAPI service
            // const { default: vapiService } = await import('./VapiService');
            // const availableVoices = vapiService.getVoiceOptions();
            const availableVoices = [];
            const voice = availableVoices.find((v: any) => v.id === voiceId);
            if (voice) {
              voiceDisplayName = voice.name;
            }
          } catch (voiceError) {
            console.warn('⚠️ Could not get voice name, using default:', voiceError);
          }
        }
      }

      const emailData = {
        firstName: simulation.user.firstName || 'Utilisateur',
        email: simulation.user.email,
        scheduledDate: new Date(simulation.scheduledDate),
        voicePreference: voiceDisplayName,
        duration: '5 minutes',
        simulationId: simulation.id,
        accessUrl: simulationUrl
      };

      console.log('📧 Sending booking confirmation email to:', emailData.email);
      console.log('📧 Email data prepared:', {
        email: emailData.email,
        firstName: emailData.firstName,
        scheduledDate: emailData.scheduledDate.toISOString(),
        simulationId: emailData.simulationId,
        hasAccessUrl: !!emailData.accessUrl,
        voicePreference: emailData.voicePreference
      });

      // Use EmailService (already imported at top of file)
      const emailSent = await EmailService.sendVoiceSimulationBookingEmail(emailData);

      if (emailSent) {
        console.log('✅ Booking confirmation email sent successfully to:', emailData.email);
        console.log('✅ Email sent with message ID (check logs for details)');
      } else {
        console.error('❌ CRITICAL: Email service returned false - email was NOT sent!');
        console.error('❌ Email data that failed:', JSON.stringify(emailData, null, 2));
        throw new Error('Email service returned false - email was not sent');
      }
    } catch (error: any) {
      console.error('❌ Error sending booking confirmation email:', {
        error: error?.message,
        stack: error?.stack,
        simulationId: simulation.id,
        userEmail: simulation.user?.email,
        errorName: error?.name,
        errorCode: error?.code
      });
      throw error; // Re-throw to let caller handle
    }
  }

  // Send results email
  private async sendResultsEmail(simulation: any): Promise<void> {
    try {
      const user = await prisma.user.findUnique({
        where: { id: simulation.userId }
      });

      if (!user) return;

      const emailData = {
        firstName: user.firstName,
        email: user.email,
        overallScore: simulation.overallScore,
        fluencyScore: simulation.fluencyScore,
        grammarScore: simulation.grammarScore,
        vocabularyScore: simulation.vocabularyScore,
        pronunciationScore: simulation.pronunciationScore,
        coherenceScore: simulation.coherenceScore,
        feedback: simulation.feedback,
        completedAt: simulation.updatedAt
      };

      await EmailService.sendVoiceSimulationResultsEmail(emailData);
    } catch (error) {
      console.error('Error sending results email:', error);
    }
  }

  // Initialize cron jobs for notifications and cleanup
  private initializeCronJobs(): void {
    // Send reminder emails 30 minutes before simulation
    cron.schedule('*/5 * * * *', async () => {
      try {
        const thirtyMinutesFromNow = new Date();
        thirtyMinutesFromNow.setMinutes(thirtyMinutesFromNow.getMinutes() + 30);

        const upcomingSimulations = await prisma.voiceSimulation.findMany({
          where: {
            scheduledDate: {
              lte: thirtyMinutesFromNow,
              gte: new Date()
            },
            status: 'SCHEDULED',
            notificationSent: false
          }
        });

        for (const simulation of upcomingSimulations) {
          // Get user data separately
          const user = await prisma.user.findUnique({
            where: { id: simulation.userId },
            select: {
              firstName: true,
              lastName: true,
              email: true
            }
          });

          if (user) {
            await this.sendReminderEmail({ ...simulation, user });
          }

          await prisma.voiceSimulation.update({
            where: { id: simulation.id },
            data: { notificationSent: true }
          });
        }
      } catch (error) {
        console.error('Error in reminder cron job:', error);
      }
    });

    // Mark sessions as EXPIRED when scheduledDate passes (runs every hour)
    cron.schedule('0 * * * *', async () => {
      await this.markExpiredSessions();
    });

    // Also run immediately on startup to catch any expired sessions
    this.markExpiredSessions().catch(error => {
      console.error('Error marking expired sessions on startup:', error);
    });
  }

  // Mark all expired sessions (SCHEDULED sessions where scheduledDate has passed)
  async markExpiredSessions(): Promise<{ scheduled: number; active: number }> {
    try {
      const now = new Date();

      // Find SCHEDULED sessions where scheduledDate has passed - use batch update for better performance
      const scheduledExpiredCount = await prisma.voiceSimulation.updateMany({
        where: {
          status: 'SCHEDULED',
          scheduledDate: {
            lt: now // scheduledDate is in the past
          }
        },
        data: {
          status: 'EXPIRED' as any
        }
      });

      console.log(`✅ Marked ${scheduledExpiredCount.count} SCHEDULED simulation(s) as EXPIRED`);

      // Also cleanup ACTIVE sessions that are past their scheduled time + duration
      const activeExpiredCount = await prisma.voiceSimulation.updateMany({
        where: {
          status: 'ACTIVE',
          scheduledDate: {
            lt: new Date(Date.now() - 30 * 60 * 1000) // 30 minutes ago
          }
        },
        data: {
          status: 'EXPIRED' as any
        }
      });

      // Clean up active sessions map
      if (activeExpiredCount.count > 0) {
        const activeExpired = await prisma.voiceSimulation.findMany({
          where: {
            status: 'EXPIRED',
            scheduledDate: {
              lt: new Date(Date.now() - 30 * 60 * 1000)
            }
          },
          select: { id: true }
        });

        activeExpired.forEach(sim => {
          this.activeSessions.delete(sim.id);
        });
      }

      console.log(`✅ Marked ${activeExpiredCount.count} ACTIVE simulation(s) as EXPIRED`);

      return {
        scheduled: scheduledExpiredCount.count,
        active: activeExpiredCount.count
      };
    } catch (error) {
      console.error('Error marking expired sessions:', error);
      throw error;
    }
  }

  // Send reminder email
  private async sendReminderEmail(simulation: any): Promise<void> {
    try {
      const simulationUrl = `${process.env.FRONTEND_URL || 'http://localhost:3000'}/voice-simulation/${simulation.id}`;

      const emailData = {
        firstName: simulation.user.firstName,
        email: simulation.user.email,
        scheduledDate: new Date(simulation.scheduledDate),
        simulationId: simulation.id,
        userId: simulation.userId
      };

      await EmailService.sendVoiceSimulationReminderEmail(emailData);
      console.log(`Reminder email sent to ${simulation.user.email} for simulation ${simulation.id}`);
    } catch (error) {
      console.error('Error sending reminder email:', error);
    }
  }

  // Get active session
  getActiveSession(simulationId: string): SimulationSession | undefined {
    return this.activeSessions.get(simulationId);
  }

  // Handle fetch_next_question function call
  // ISSUE 4 FIX: Query Prisma instead of in-memory Map (like working simulator)
  async handleFetchNextQuestion(
    simulationId: string,
    level: string,
    category?: string,
    excludeQuestionIds: string[] = [],
    callId?: string // VAPI callId to query Prisma
  ): Promise<any> {
    try {
      const { session: loadedSession, prismaSession } = await this.loadSessionState(simulationId, callId);
      const session = loadedSession;

      if (!session) {
        throw new Error('Active session not found in Prisma or memory');
      }

      const elapsedSeconds = Math.floor((Date.now() - session.startTime.getTime()) / 1000);
      const normalizedRequestedLevel = (level || session.currentLevel || 'A1').toUpperCase();
      const determineTimelineWindow = (seconds: number) => {
        if (seconds < 120) {
          return {
            phase: 'A',
            allowedLevels: ['A1', 'A2'],
            fallbackLevel: 'A1',
            preferredCategory: 'GENERAL'
          };
        }
        if (seconds < 240) {
          return {
            phase: 'B',
            allowedLevels: ['B1', 'B2'],
            fallbackLevel: 'B1',
            preferredCategory: 'WORK'
          };
        }
        return {
          phase: 'C',
          allowedLevels: ['B2', 'C1', 'C2'],
          fallbackLevel: 'B2',
          preferredCategory: 'IMMIGRATION'
        };
      };

      const timelineWindow = determineTimelineWindow(elapsedSeconds);
      let levelToUse = timelineWindow.allowedLevels.includes(normalizedRequestedLevel)
        ? normalizedRequestedLevel
        : timelineWindow.fallbackLevel;

      if (levelToUse !== normalizedRequestedLevel) {
        console.log('ℹ️ Timeline enforcement overriding requested level', {
          requested: normalizedRequestedLevel,
          enforced: levelToUse,
          elapsedSeconds
        });
      }

      const effectiveCategory = category || timelineWindow.preferredCategory;

      // Fetch questions from progressive cache / database
      const questions = await vapiService.getRandomQuestions(levelToUse, 30);

      // Filter by category if specified
      let filteredQuestions = questions;
      if (effectiveCategory) {
        filteredQuestions = questions.filter((q: any) => {
          const qCategory = (q.category || 'GENERAL').toString();
          return qCategory === effectiveCategory;
        });
      }

      // Exclude already asked questions
      const askedQuestionIds = session.askedQuestions ? Array.from(session.askedQuestions.keys()) : [];
      const exclusionSet = new Set([...(excludeQuestionIds || []), ...askedQuestionIds]);

      const availableQuestions = filteredQuestions.filter((q: any) => {
        const qId = q.id || q.questionId || JSON.stringify(q);
        return !exclusionSet.has(qId);
      });

      if (availableQuestions.length === 0) {
        for (const fallbackLevel of timelineWindow.allowedLevels) {
          const fallbackQuestions = (await vapiService.getRandomQuestions(fallbackLevel, 40)).filter((q: any) => {
            const qId = q.id || q.questionId || JSON.stringify(q);
            const qCategory = (q.category || 'GENERAL').toString();
            return !exclusionSet.has(qId) && (!effectiveCategory || qCategory === effectiveCategory);
          });
          if (fallbackQuestions.length > 0) {
            const selectedFallback = fallbackQuestions[Math.floor(Math.random() * fallbackQuestions.length)];
            console.log('ℹ️ Fallback question selected based on timeline window', {
              fallbackLevel,
              effectiveCategory
            });
            return {
              question: selectedFallback.question || selectedFallback.text || selectedFallback.questionText || '',
              questionId: selectedFallback.id || selectedFallback.questionId || JSON.stringify(selectedFallback),
              level: selectedFallback.level || fallbackLevel,
              category: selectedFallback.category || effectiveCategory || 'GENERAL',
              availableCount: fallbackQuestions.length
            };
          }
        }
        // As a final fallback, retrieve B1 questions regardless of category
        const fallbackQuestions = (await vapiService.getRandomQuestions('B1', 40)).filter((q: any) => {
          const qId = q.id || q.questionId || JSON.stringify(q);
          return !exclusionSet.has(qId);
        });

        if (fallbackQuestions.length > 0) {
          const selectedQuestion = fallbackQuestions[Math.floor(Math.random() * fallbackQuestions.length)];
          return {
            question: selectedQuestion.question || selectedQuestion.text || selectedQuestion.questionText || '',
            questionId: selectedQuestion.id || selectedQuestion.questionId || JSON.stringify(selectedQuestion),
            level: selectedQuestion.level || levelToUse,
            category: selectedQuestion.category || effectiveCategory || 'GENERAL',
            availableCount: fallbackQuestions.length
          };
        }
      }

      const selectedQuestion = availableQuestions[Math.floor(Math.random() * availableQuestions.length)];
      session.currentLevel = (selectedQuestion.level || levelToUse || session.currentLevel || 'A1').toUpperCase();

      // Mark as asked
      const questionId = selectedQuestion.id || selectedQuestion.questionId || JSON.stringify(selectedQuestion);
      session.askedQuestions.set(questionId, {
        question: selectedQuestion.question || selectedQuestion.text || selectedQuestion.questionText,
        level: selectedQuestion.level || levelToUse,
        category: selectedQuestion.category || effectiveCategory || 'GENERAL',
        timestamp: new Date()
      });
      session.questionCount++;

      // PRISMA PERSISTENCE: Update Prisma session with asked question
      if (prismaSession && callId) {
        try {
          const questionState = prismaSession.question_state || { askedQuestions: [], questionCount: 0 };
          questionState.askedQuestions = questionState.askedQuestions || [];
          questionState.askedQuestions.push({
            questionId,
            question: selectedQuestion.question || selectedQuestion.text || selectedQuestion.questionText,
            level: selectedQuestion.level || levelToUse,
            category: selectedQuestion.category || category || 'GENERAL',
            timestamp: new Date().toISOString()
          });
          questionState.questionCount = (questionState.questionCount || 0) + 1;
          questionState.currentLevel = session.currentLevel || levelToUse;
          if (session.voiceId) {
            questionState.voiceId = session.voiceId;
          }

          await prisma.vapiActiveSession.updateMany({
            where: { callId: callId },
            data: { question_state: questionState }
          });
          prismaSession.question_state = questionState;
        } catch (updateError: any) {
          console.error('⚠️ Failed to update Prisma session (non-fatal):', updateError.message);
        }
      }

      this.activeSessions.set(simulationId, session);

      return {
        question: selectedQuestion.question || selectedQuestion.text || selectedQuestion.questionText || '',
        questionId: questionId,
        level: selectedQuestion.level || levelToUse,
        category: selectedQuestion.category || category || 'GENERAL',
        availableCount: availableQuestions.length
      };
    } catch (error) {
      console.error('Error fetching next question:', error);
      throw error;
    }
  }

  // Handle store_question_response function call
  // ISSUE 4 FIX: Update Prisma session instead of just in-memory Map
  async handleStoreQuestionResponse(
    simulationId: string,
    questionId: string,
    questionText: string,
    questionLevel: string,
    questionCategory: string | undefined,
    studentResponse: string,
    timestamp?: string,
    callId?: string // VAPI callId to update Prisma
  ): Promise<any> {
    try {
      const { session: loadedSession, prismaSession } = await this.loadSessionState(simulationId, callId);
      const session = loadedSession;

      if (!session) {
        throw new Error('Active session not found in Prisma or memory');
      }

      // Store question-response pair
      const responseData = {
        questionId,
        questionText,
        questionLevel: questionLevel || session.currentLevel,
        questionCategory: questionCategory || 'GENERAL',
        studentResponse,
        timestamp: timestamp ? new Date(timestamp) : new Date()
      };

      session.questionResponses.set(questionId, responseData);
      this.activeSessions.set(simulationId, session);

      // PRISMA PERSISTENCE: Update Prisma session with response
      if (callId && prismaSession) {
        try {
          const questionState = prismaSession.question_state || { askedQuestions: [], questionCount: 0, responses: [], performanceScores: session.performanceScores };
          questionState.responses = questionState.responses || [];
          questionState.responses.push({
            questionId,
            questionText,
            questionLevel,
            questionCategory: questionCategory || 'GENERAL',
            studentResponse,
            timestamp: timestamp || new Date().toISOString()
          });
          questionState.currentLevel = session.currentLevel;
          if (session.voiceId) {
            questionState.voiceId = session.voiceId;
          }

          await prisma.vapiActiveSession.updateMany({
            where: { callId: callId },
            data: { question_state: questionState }
          });
          prismaSession.question_state = questionState;
        } catch (updateError: any) {
          console.error('⚠️ Failed to update Prisma session (non-fatal):', updateError.message);
        }
      }

      // Update simulation data in database
      const currentQuestionsData = (session as any).questionsData || {};
      if (!currentQuestionsData.responses) {
        currentQuestionsData.responses = [];
      }

      currentQuestionsData.responses.push(responseData);

      await prisma.voiceSimulation.update({
        where: { id: simulationId },
        data: {
          questionsData: currentQuestionsData
        }
      });

      console.log(`✅ Stored question-response: ${questionId}`);

      return {
        success: true,
        message: 'Question-response stored successfully',
        questionId,
        responseCount: session.questionResponses.size
      };
    } catch (error) {
      console.error('Error storing question-response:', error);
      throw error;
    }
  }

  // Handle analyze_response function call
  // PRISMA PERSISTENCE: Read from Prisma first
  async handleAnalyzeResponse(
    simulationId: string,
    questionId: string,
    studentResponse: string,
    questionLevel: string,
    conversationContext?: string,
    callId?: string
  ): Promise<any> {
    try {
      const { session: loadedSession, prismaSession } = await this.loadSessionState(simulationId, callId);
      const session = loadedSession;

      if (!session) {
        throw new Error(`Active session not found in Prisma or memory for simulation ${simulationId}`);
      }

      // Perform real-time analysis using Mistral AI
      const analysis = await this.analyzeResponseRealTime(
        studentResponse,
        questionLevel,
        conversationContext
      );

      // Store analysis in session
      const responseData = session.questionResponses.get(questionId);
      const askedQuestion = session.askedQuestions?.get(questionId);
      const resolvedQuestionText = responseData?.questionText || askedQuestion?.question || 'Question';
      const resolvedQuestionCategory = responseData?.questionCategory || askedQuestion?.category || 'GENERAL';

      if (responseData) {
        responseData.analysis = analysis;
        session.questionResponses.set(questionId, responseData);
      }

      // Update performance scores
      session.performanceScores.fluency.push(analysis.fluencyScore);
      session.performanceScores.grammar.push(analysis.grammarScore);
      session.performanceScores.vocabulary.push(analysis.vocabularyScore);
      session.performanceScores.pronunciation.push(analysis.pronunciationScore);
      session.performanceScores.coherence.push(analysis.coherenceScore);

      // PRISMA PERSISTENCE: Update Prisma session with analysis and performance
      if (callId && prismaSession) {
        try {
          const questionState = prismaSession.question_state || {};
          questionState.performanceScores = questionState.performanceScores || {
            fluency: [],
            grammar: [],
            vocabulary: [],
            pronunciation: [],
            coherence: []
          };
          questionState.performanceScores.fluency = session.performanceScores.fluency;
          questionState.performanceScores.grammar = session.performanceScores.grammar;
          questionState.performanceScores.vocabulary = session.performanceScores.vocabulary;
          questionState.performanceScores.pronunciation = session.performanceScores.pronunciation;
          questionState.performanceScores.coherence = session.performanceScores.coherence;
          questionState.currentLevel = session.currentLevel;
          if (session.voiceId) {
            questionState.voiceId = session.voiceId;
          }

          questionState.responses = questionState.responses || [];
          const idx = questionState.responses.findIndex((r: any) => r.questionId === questionId);
          if (idx >= 0) {
            questionState.responses[idx].analysis = analysis;
          } else {
            questionState.responses.push({
              questionId,
              questionText: resolvedQuestionText,
              questionLevel,
              questionCategory: resolvedQuestionCategory,
              studentResponse,
              analysis
            });
          }

          await prisma.vapiActiveSession.updateMany({
            where: { callId: callId },
            data: { question_state: questionState }
          });
        } catch (updateError: any) {
          console.error('⚠️ Failed to update Prisma session (non-fatal):', updateError.message);
        }
      }

      // Update current level based on performance
      const avgScore = (
        analysis.fluencyScore +
        analysis.grammarScore +
        analysis.vocabularyScore +
        analysis.pronunciationScore +
        analysis.coherenceScore
      ) / 5;

      if (avgScore >= 75 && session.currentLevel === 'A1') {
        session.currentLevel = 'A2';
      } else if (avgScore >= 75 && session.currentLevel === 'A2') {
        session.currentLevel = 'B1';
      } else if (avgScore >= 80 && session.currentLevel === 'B1') {
        session.currentLevel = 'B2';
      } else if (avgScore < 50 && session.currentLevel !== 'A1') {
        // Downgrade if performance is poor
        const levels = ['A1', 'A2', 'B1', 'B2'];
        const currentIndex = levels.indexOf(session.currentLevel);
        if (currentIndex > 0) {
          session.currentLevel = levels[currentIndex - 1];
        }
      }

      this.activeSessions.set(simulationId, session);

      console.log(`✅ Analyzed response: ${questionId}`, {
        avgScore: avgScore.toFixed(1),
        newLevel: session.currentLevel
      });

      return {
        success: true,
        analysis: {
          fluencyScore: analysis.fluencyScore,
          grammarScore: analysis.grammarScore,
          vocabularyScore: analysis.vocabularyScore,
          pronunciationScore: analysis.pronunciationScore,
          coherenceScore: analysis.coherenceScore,
          overallScore: analysis.overallScore,
          strengths: analysis.strengths || [],
          weaknesses: analysis.weaknesses || [],
          recommendations: analysis.recommendations || [],
          suggestedNextLevel: session.currentLevel
        }
      };
    } catch (error) {
      console.error('Error analyzing response:', error);
      throw error;
    }
  }

  // Handle get_next_difficulty_level function call
  // PRISMA PERSISTENCE: Read from Prisma first
  async handleGetNextDifficultyLevel(
    simulationId: string,
    currentLevel: string,
    performanceScores: any,
    callId?: string
  ): Promise<any> {
    try {
      const { session: loadedSession, prismaSession } = await this.loadSessionState(simulationId, callId);
      const session = loadedSession;

      if (!session) {
        throw new Error(`Active session not found in Prisma or memory for simulation ${simulationId}`);
      }

      const levels = ['A1', 'A2', 'B1', 'B2'];
      const currentIndex = levels.indexOf(currentLevel);

      const sourceScores = performanceScores && Object.keys(performanceScores).length > 0
        ? performanceScores
        : (prismaSession?.question_state?.performanceScores || session.performanceScores);

      const normalizeScore = (value: any) => {
        if (Array.isArray(value)) {
          if (value.length === 0) return 0;
          const sum = value.reduce((acc, v) => acc + (Number(v) || 0), 0);
          return sum / value.length;
        }
        return Number(value) || 0;
      };

      const resolvedScores = {
        fluency: normalizeScore(sourceScores?.fluency),
        grammar: normalizeScore(sourceScores?.grammar),
        vocabulary: normalizeScore(sourceScores?.vocabulary),
        pronunciation: normalizeScore(sourceScores?.pronunciation),
        coherence: normalizeScore(sourceScores?.coherence)
      };

      const avgScore = (
        resolvedScores.fluency +
        resolvedScores.grammar +
        resolvedScores.vocabulary +
        resolvedScores.pronunciation +
        resolvedScores.coherence
      ) / 5;

      let nextLevel = currentLevel;
      if (avgScore >= 80 && currentIndex < levels.length - 1) {
        nextLevel = levels[currentIndex + 1];
      } else if (avgScore >= 65 && currentIndex < levels.length - 1) {
        nextLevel = levels[currentIndex + 1];
      } else if (avgScore < 50 && currentIndex > 0) {
        nextLevel = levels[currentIndex - 1];
      }

      session.currentLevel = nextLevel;
      this.activeSessions.set(simulationId, session);

      if (callId && prismaSession) {
        try {
          const questionState = prismaSession.question_state || {};
          questionState.currentLevel = nextLevel;
          if (session.voiceId) {
            questionState.voiceId = session.voiceId;
          }
          questionState.performanceScores = resolvedScores;

          await prisma.vapiActiveSession.updateMany({
            where: { callId: callId },
            data: { question_state: questionState }
          });
        } catch (updateError: any) {
          console.error('⚠️ Failed to update Prisma session (non-fatal):', updateError.message);
        }
      }

      return {
        nextLevel,
        currentLevel,
        averageScore: avgScore.toFixed(1),
        recommendation: avgScore >= 75
          ? 'Augmenter la difficulté'
          : avgScore < 50
            ? 'Maintenir ou diminuer la difficulté'
            : 'Maintenir la difficulté actuelle'
      };
    } catch (error) {
      console.error('Error determining next difficulty level:', error);
      throw error;
    }
  }

  // Handle get_question_count function call
  async handleGetQuestionCount(simulationId: string, callId?: string): Promise<any> {
    try {
      const { session: loadedSession } = await this.loadSessionState(simulationId, callId);
      const session = loadedSession;
      if (!session) {
        throw new Error('Active session not found');
      }

      const elapsedTime = (new Date().getTime() - session.startTime.getTime()) / 1000;
      const remainingTime = 300 - elapsedTime; // 5 minutes = 300 seconds
      const timePerQuestion = elapsedTime / session.questionCount || 30;
      const estimatedQuestionsRemaining = Math.floor(remainingTime / Math.max(timePerQuestion, 15));
      const targetQuestions = 8; // Minimum target
      const maxQuestions = 12; // Maximum target

      return {
        questionCount: session.questionCount,
        elapsedTime: Math.round(elapsedTime),
        remainingTime: Math.round(remainingTime),
        estimatedQuestionsRemaining,
        shouldAskMore: session.questionCount < targetQuestions,
        isOnTrack: session.questionCount >= targetQuestions && session.questionCount <= maxQuestions,
        recommendation: session.questionCount < targetQuestions
          ? `Posez plus de questions rapidement. Objectif: ${targetQuestions} questions minimum.`
          : session.questionCount >= maxQuestions
            ? 'Vous avez atteint le nombre maximum recommandé de questions.'
            : `Continuez au rythme actuel. Objectif: ${maxQuestions} questions maximum.`
      };
    } catch (error) {
      console.error('Error getting question count:', error);
      throw error;
    }
  }

  // Real-time response analysis using Mistral AI
  private async analyzeResponseRealTime(
    studentResponse: string,
    questionLevel: string,
    conversationContext?: string
  ): Promise<any> {
    try {
      const systemPrompt = 'Tu es un expert en évaluation de français pour les tests TCF/TEF/FLS/FLE. Analyse les réponses en temps réel et fournis des évaluations précises et constructives. Réponds UNIQUEMENT avec un JSON valide, sans texte supplémentaire.';

      const analysisPrompt = `
Analysez cette réponse d'un candidat à une question de niveau ${questionLevel} en français et fournissez une évaluation détaillée en temps réel.

RÉPONSE DU CANDIDAT:
${studentResponse}

${conversationContext ? `CONTEXTE DE LA CONVERSATION:\n${conversationContext}\n` : ''}

Évaluez selon ces 5 critères (score de 0 à 100 pour chaque):

1. FLUIDITÉ: Capacité à parler sans hésitations excessives, rythme naturel, aisance
2. GRAMMAIRE: Correction grammaticale, structures complexes, accords
3. VOCABULAIRE: Richesse, précision, registre approprié, variété lexicale
4. PRONONCIATION: Clarté, accent, intonation (basé sur la transcription)
5. COHÉRENCE: Logique du discours, organisation des idées, pertinence

Fournissez également:
- Forces (points forts) - liste de 2-3 points
- Faiblesses (points à améliorer) - liste de 2-3 points
- Recommandations spécifiques - 2-3 recommandations concrètes

RÉPONDEZ UNIQUEMENT avec un JSON dans ce format exact:
{
  "overallScore": number,
  "fluencyScore": number,
  "grammarScore": number,
  "vocabularyScore": number,
  "pronunciationScore": number,
  "coherenceScore": number,
  "strengths": ["force 1", "force 2", "force 3"],
  "weaknesses": ["faiblesse 1", "faiblesse 2", "faiblesse 3"],
  "recommendations": ["recommandation 1", "recommandation 2", "recommandation 3"],
  "feedback": "Commentaire constructif et encourageant en français"
}`;

      console.log('🤖 Using Mistral AI for voice simulation analysis...');

      const analysisText = await mistralApiManager.generateContent(analysisPrompt, {
        systemPrompt: systemPrompt,
        model: 'mistral-small-latest',
        temperature: 0.3,
        maxTokens: 800
      });

      // Clean the response - remove markdown code blocks if present
      let cleanedText = analysisText.trim();
      if (cleanedText.startsWith('```json')) {
        cleanedText = cleanedText.replace(/```json\n?/g, '').replace(/```\n?/g, '');
      } else if (cleanedText.startsWith('```')) {
        cleanedText = cleanedText.replace(/```\n?/g, '');
      }

      // Parse JSON response
      const analysis = JSON.parse(cleanedText);

      // Validate required fields
      if (!analysis.overallScore || !analysis.fluencyScore || !analysis.grammarScore ||
        !analysis.vocabularyScore || !analysis.pronunciationScore || !analysis.coherenceScore) {
        throw new Error('Invalid analysis response structure from Mistral AI');
      }

      console.log('✅ Mistral AI analysis completed successfully');
      return analysis;
    } catch (error: any) {
      console.error('❌ Error in real-time analysis with Mistral AI:', error);

      // Try to extract JSON from error response if possible
      if (error.message && error.message.includes('JSON')) {
        try {
          const jsonMatch = error.message.match(/\{[\s\S]*\}/);
          if (jsonMatch) {
            const analysis = JSON.parse(jsonMatch[0]);
            console.log('✅ Extracted JSON from error response');
            return analysis;
          }
        } catch (parseError) {
          console.warn('⚠️ Could not parse JSON from error response');
        }
      }

      // Return default analysis if error
      return {
        overallScore: 50,
        fluencyScore: 50,
        grammarScore: 50,
        vocabularyScore: 50,
        pronunciationScore: 50,
        coherenceScore: 50,
        strengths: ['Analyse en cours...'],
        weaknesses: ['Analyse en cours...'],
        recommendations: ['Analyse en cours...'],
        feedback: 'Analyse en cours de traitement...'
      };
    }
  }

  // Cancel a voice simulation
  async cancelSimulation(simulationId: string, userId: string, language: Language = 'fr'): Promise<any> {
    try {
      console.log('🗑️ cancelSimulation called:', {
        simulationId,
        userId,
        simulationIdType: typeof simulationId,
        simulationIdLength: simulationId?.length,
        userIdType: typeof userId
      });

      // Clean IDs (remove whitespace if any)
      const cleanSimulationId = simulationId?.trim();
      const cleanUserId = userId?.trim();

      console.log('🔍 Cleaned IDs:', {
        simulationId: cleanSimulationId,
        userId: cleanUserId
      });

      // Find the simulation - try with cleaned IDs
      let simulation = await prisma.voiceSimulation.findFirst({
        where: {
          id: cleanSimulationId,
          userId: cleanUserId
        }
      });

      // If not found, try original IDs
      if (!simulation) {
        simulation = await prisma.voiceSimulation.findFirst({
          where: { id: simulationId, userId }
        });
      }

      console.log('🔍 Simulation lookup result:', {
        found: !!simulation,
        simulationId: cleanSimulationId,
        userId: cleanUserId,
        triedOriginalIds: !simulation
      });

      if (!simulation) {
        // Try to find it without userId check to see if ID exists at all
        const anySimulation = await prisma.voiceSimulation.findUnique({
          where: { id: cleanSimulationId || simulationId },
          select: {
            id: true,
            userId: true,
            status: true
          }
        });

        console.log('🔍 Simulation exists (any user):', {
          found: !!anySimulation,
          simulationId: cleanSimulationId || simulationId,
          actualUserId: anySimulation?.userId,
          actualUserIdType: typeof anySimulation?.userId,
          actualUserIdLength: anySimulation?.userId?.length,
          requestedUserId: cleanUserId || userId,
          requestedUserIdType: typeof (cleanUserId || userId),
          requestedUserIdLength: (cleanUserId || userId)?.length,
          belongsToUser: anySimulation?.userId === cleanUserId || anySimulation?.userId === userId,
          userIdsMatch: anySimulation?.userId === cleanUserId || anySimulation?.userId === userId,
          exactComparison: anySimulation?.userId === (cleanUserId || userId),
          stringComparison: String(anySimulation?.userId) === String(cleanUserId || userId)
        });

        if (anySimulation) {
          const errorMessage = language === 'fr'
            ? `Cette simulation appartient à un autre utilisateur. Simulation: ${anySimulation.userId}, Token: ${cleanUserId || userId}`
            : `This simulation belongs to another user. Simulation: ${anySimulation.userId}, Token: ${cleanUserId || userId}`;
          console.log('❌ SIMULATION FOUND BUT USER ID MISMATCH!');
          console.log('   Simulation belongs to:', anySimulation.userId);
          console.log('   Token claims userId:', cleanUserId || userId);
          console.log('   This means the user is trying to cancel a simulation they don\'t own!');
          throw new Error(errorMessage);
        }

        throw new Error(I18nService.t('voice.simulation_not_found', language));
      }

      if (simulation.status === 'COMPLETED' || simulation.status === 'CANCELLED') {
        throw new Error(language === 'fr'
          ? 'Cette simulation ne peut pas être annulée'
          : 'This simulation cannot be cancelled');
      }

      // Update simulation status
      const updatedSimulation = await prisma.voiceSimulation.update({
        where: { id: simulationId },
        data: {
          status: 'CANCELLED',
          updatedAt: new Date()
        }
      });

      // Send cancellation email
      await this.sendCancellationEmail(simulation, language);

      return updatedSimulation;
    } catch (error) {
      console.error('Error cancelling simulation:', error);
      throw error;
    }
  }

  // Reschedule a voice simulation
  async rescheduleSimulation(
    simulationId: string,
    userId: string,
    newDate: Date,
    voicePreference?: string,
    language: Language = 'fr'
  ): Promise<any> {
    try {
      console.log('📅 rescheduleSimulation called:', {
        simulationId,
        userId,
        newDate: newDate.toISOString(),
        simulationIdType: typeof simulationId,
        simulationIdLength: simulationId?.length,
        userIdType: typeof userId
      });

      // Clean IDs (remove whitespace if any)
      const cleanSimulationId = simulationId?.trim();
      const cleanUserId = userId?.trim();

      console.log('🔍 Cleaned IDs (reschedule):', {
        simulationId: cleanSimulationId,
        userId: cleanUserId
      });

      // Find the simulation - try with cleaned IDs
      let simulation = await prisma.voiceSimulation.findFirst({
        where: {
          id: cleanSimulationId,
          userId: cleanUserId
        }
      });

      // If not found, try original IDs
      if (!simulation) {
        simulation = await prisma.voiceSimulation.findFirst({
          where: { id: simulationId, userId }
        });
      }

      console.log('🔍 Simulation lookup result (reschedule):', {
        found: !!simulation,
        simulationId: cleanSimulationId,
        userId: cleanUserId,
        triedOriginalIds: !simulation
      });

      if (!simulation) {
        // Try to find it without userId check to see if ID exists at all
        const anySimulation = await prisma.voiceSimulation.findUnique({
          where: { id: cleanSimulationId || simulationId }
        });

        console.log('🔍 Simulation exists (any user) - reschedule:', {
          found: !!anySimulation,
          belongsToUser: anySimulation?.userId === cleanUserId || anySimulation?.userId === userId,
          actualUserId: anySimulation?.userId,
          requestedUserId: cleanUserId || userId,
          userIdsMatch: anySimulation?.userId === cleanUserId || anySimulation?.userId === userId
        });

        throw new Error(I18nService.t('voice.simulation_not_found', language));
      }

      // Allow rescheduling for SCHEDULED, ACTIVE, and EXPIRED sessions
      // Only block COMPLETED and CANCELLED (not EXPIRED)
      if (simulation.status === 'COMPLETED' || simulation.status === 'CANCELLED') {
        throw new Error(language === 'fr'
          ? 'Cette simulation ne peut pas être reprogrammée'
          : 'This simulation cannot be rescheduled');
      }

      // Check if new date is available
      const isAvailable = await this.isSlotAvailable(newDate);
      if (!isAvailable) {
        throw new Error(language === 'fr'
          ? 'Ce créneau n\'est pas disponible'
          : 'This time slot is not available');
      }

      // Update simulation - if it was EXPIRED, change status to SCHEDULED
      const updateData: any = {
        scheduledDate: newDate,
        updatedAt: new Date()
      };

      // If simulation was EXPIRED, change status to SCHEDULED
      if (simulation.status === 'EXPIRED') {
        updateData.status = 'SCHEDULED';
      }

      // Handle voice preference - convert voice ID string to VoiceType enum
      if (voicePreference) {
        // Extract gender from voice ID (e.g., "france_female_1" -> "FEMALE")
        const gender = voicePreference.toLowerCase().includes('male') ? 'MALE' : 'FEMALE';
        updateData.voicePreference = gender;

        // Store voice ID in questionsData for later use during simulation
        const existingQuestionsData = (simulation.questionsData as any) || {};
        updateData.questionsData = {
          ...existingQuestionsData,
          voiceId: voicePreference
        };
      }

      const updatedSimulation = await prisma.voiceSimulation.update({
        where: { id: simulationId },
        data: updateData
      });

      // Send rescheduling confirmation email asynchronously (non-blocking for speed)
      // Email will be sent in background, reschedule returns immediately
      console.log('📧 [RESCHEDULE] Sending email asynchronously for simulation:', updatedSimulation.id);
      this.sendReschedulingEmail(updatedSimulation, language).catch(emailError => {
        console.error('📧 [RESCHEDULE] Error in sendReschedulingEmail (non-blocking):', {
          error: emailError?.message,
          stack: emailError?.stack,
          simulationId: updatedSimulation.id
        });
      });

      // Clear cached history so UI sees the new schedule immediately
      this.invalidateUserSimulationCache(updatedSimulation.userId);

      return updatedSimulation;
    } catch (error) {
      console.error('Error rescheduling simulation:', error);
      throw error;
    }
  }

  // Check if a time slot is available
  private async isSlotAvailable(date: Date): Promise<boolean> {
    const hourStart = new Date(date);
    hourStart.setMinutes(0, 0, 0);

    const hourEnd = new Date(hourStart);
    hourEnd.setHours(hourEnd.getHours() + 1);

    const existingCount = await prisma.voiceSimulation.count({
      where: {
        scheduledDate: {
          gte: hourStart,
          lt: hourEnd
        },
        status: {
          in: ['SCHEDULED', 'ACTIVE']
        }
      }
    });

    return existingCount < 10; // Max 10 simulations per hour
  }

  // Send cancellation email
  private async sendCancellationEmail(simulation: any, language: Language): Promise<void> {
    try {
      // Get user info
      const user = await prisma.user.findUnique({
        where: { id: simulation.userId },
        select: { firstName: true, email: true }
      });

      if (user) {
        const { EmailService } = await import('./EmailService');

        // Get voice preference from simulation
        let voicePreference = null;
        try {
          // TEMP FIX: Disabled VAPI service
          // const { default: vapiService } = await import('./VapiService');
          // const availableVoices = vapiService.getVoiceOptions();
          const availableVoices = [];

          const resolveVoiceName = (voiceId?: string | null) => {
            if (!voiceId) return null;
            const voice = availableVoices.find((v: any) => v.id === voiceId);
            return voice ? voice.name : voiceId;
          };

          voicePreference = resolveVoiceName(simulation.voicePreference);
          if (!voicePreference && simulation.questionsData) {
            const parsedQuestionsData =
              typeof simulation.questionsData === 'string'
                ? JSON.parse(simulation.questionsData)
                : simulation.questionsData;
            voicePreference = resolveVoiceName(parsedQuestionsData?.voiceId);
          }
        } catch (e) {
          voicePreference = simulation.voicePreference || null;
        }

        const emailData = {
          firstName: user.firstName,
          email: user.email,
          scheduledDate: simulation.scheduledDate ? new Date(simulation.scheduledDate) : null,
          voicePreference: voicePreference || undefined,
          duration: simulation.duration ? `${Math.floor(simulation.duration / 60)} minutes` : undefined,
          simulationId: simulation.id
        };

        await EmailService.sendVoiceSimulationCancellationEmail(emailData);
        console.log('✅ Voice simulation cancellation email sent successfully to:', user.email);
      }
    } catch (error) {
      console.error('❌ Error sending voice simulation cancellation email:', error);
      // Don't fail cancellation if email fails - just log the error
    }
  }

  // Send rescheduling email
  private async sendReschedulingEmail(simulation: any, language: Language): Promise<void> {
    console.log('📧 [RESCHEDULE EMAIL] Starting email send process for simulation:', simulation.id);

    const user = await prisma.user.findUnique({
      where: { id: simulation.userId },
      select: { firstName: true, email: true }
    });

    console.log('📧 [RESCHEDULE EMAIL] User lookup result:', {
      found: !!user,
      userId: simulation.userId,
      email: user?.email
    });

    if (!user) {
      throw new Error(`User ${simulation.userId} not found - cannot send rescheduling email`);
    }

    const { default: TemporaryTokenService } = await import('./TemporaryTokenService');
    const scheduledDate = new Date(simulation.scheduledDate);
    const durationInSeconds = simulation.duration || 300;
    const estimatedEndTime = new Date(scheduledDate.getTime() + durationInSeconds * 1000);
    const now = new Date();
    const hoursUntilEstimatedEnd = Math.max(1, (estimatedEndTime.getTime() - now.getTime()) / (1000 * 60 * 60) + (2 / 60));

    const temporaryToken = await TemporaryTokenService.generateToken(
      simulation.userId,
      simulation.id,
      'voice',
      hoursUntilEstimatedEnd
    );

    const simulationUrl = `${process.env.FRONTEND_URL || 'http://localhost:3000'}/simulation-vocale/${simulation.id}?token=${temporaryToken}`;

    let voiceDisplayName = simulation.voicePreference === 'MALE' ? 'Voix masculine' : 'Voix féminine';
    if (simulation.questionsData && typeof simulation.questionsData === 'object') {
      const questionsData = simulation.questionsData as any;
      const voiceId = questionsData.voiceId;
      if (voiceId) {
        const availableVoices = vapiService.getVoiceOptions();
        const voice = availableVoices.find(v => v.id === voiceId);
        if (voice) {
          voiceDisplayName = voice.name;
        }
      }
    }

    const emailData = {
      firstName: user.firstName,
      email: user.email,
      scheduledDate: scheduledDate,
      voicePreference: voiceDisplayName,
      duration: `${Math.floor((simulation.duration || 300) / 60)} minutes`,
      simulationId: simulation.id,
      accessUrl: simulationUrl
    };

    console.log('📧 [RESCHEDULE EMAIL] Calling EmailService.sendVoiceSimulationReschedulingEmail with data:', {
      email: emailData.email,
      firstName: emailData.firstName,
      scheduledDate: emailData.scheduledDate,
      hasAccessUrl: !!emailData.accessUrl
    });

    const emailSent = await EmailService.sendVoiceSimulationReschedulingEmail(emailData);

    if (!emailSent) {
      throw new Error(`EmailService returned false when sending rescheduling email to ${user.email}`);
    }

    console.log('✅ Rescheduling confirmation email sent successfully to:', user.email);
  }
}

export default new VoiceSimulationService();
