// @ts-nocheck
export {};
// Use centralized prisma instance (same as voice simulation service)
// This ensures we use the correct Prisma Client that matches the schema
// Voice simulation uses: import { prisma } from '@/lib/prisma'
// We need to use the same instance to avoid Prisma Client mismatch
const { PrismaClient } = require('@prisma/client');

// Create prisma instance - use same pattern as voice simulation
// The centralized prisma.ts is TypeScript, so we create our own instance here
// but ensure it uses the same PrismaClient from the correct node_modules
// Disable query engine caching to avoid "cached plan must not change result type" errors
const prisma = new PrismaClient({
  log: ['error', 'warn'],
  datasources: {
    db: {
      url: process.env.DATABASE_URL,
    },
  },
});

import geminiApiManager from '@shared/utils/geminiApiManager';
const { logger } = require('@shared/utils/logger');
const { ValidationError, NotFoundError } = require('@shared/utils/errors');

// Active session tracking for immigration simulations (similar to voice simulation)
// Stores: askedQuestions, questionResponses, currentLevel, performanceScores
const activeImmigrationSessions = new Map();

class ImmigrationSimulationService {
  /**
   * Get active session for tracking questions and responses
   */
  static getActiveSession(sessionId) {
    return activeImmigrationSessions.get(sessionId);
  }

  static extractSessionPreferences(session) {
    const preferences = {
      topic: null,
      normalizedTopic: null,
      bookingType: session?.bookingType || null,
      requirements: [],
      country: session?.country || null,
      voicePreference: session?.voicePreference || null
    };

    const collectFromData = (rawData) => {
      if (!rawData) return;
      let data = rawData;
      if (typeof rawData === 'string') {
        try {
          data = JSON.parse(rawData);
        } catch (e) {
          console.warn('Failed to parse session preference data:', e?.message);
          return;
        }
      }
      if (!data || typeof data !== 'object') return;
      if (!preferences.topic && typeof data.topic === 'string') {
        preferences.topic = data.topic;
      }
      if (Array.isArray(data.requirements)) {
        preferences.requirements = data.requirements;
      }
      if (!preferences.country && typeof data.country === 'string') {
        preferences.country = data.country;
      }
      if (!preferences.voicePreference && typeof data.voicePreference === 'string') {
        preferences.voicePreference = data.voicePreference;
      }
    };

    collectFromData(session?.questionsData);

    if (session?.personalInfo) {
      try {
        const info = typeof session.personalInfo === 'string'
          ? JSON.parse(session.personalInfo)
          : session.personalInfo;
        if (info?.questionsData) {
          collectFromData(info.questionsData);
        }
        if (!preferences.topic && typeof info?.topic === 'string') {
          preferences.topic = info.topic;
        }
        if (Array.isArray(info?.requirements)) {
          preferences.requirements = info.requirements;
        }
        if (!preferences.country && typeof info?.country === 'string') {
          preferences.country = info.country;
        }
      } catch (e) {
        console.warn('Failed to parse personalInfo for preferences:', e?.message);
      }
    }

    if (!preferences.topic && typeof session?.immigrationType === 'string') {
      preferences.topic = session.immigrationType;
    }

    const normalizeTopic = (value) => {
      if (!value || typeof value !== 'string') return null;
      const key = value.toLowerCase();
      const map = {
        immigration: 'immigration',
        general: 'immigration',
        work: 'work',
        skilled_worker: 'work',
        work_permit: 'work',
        school: 'student',
        student: 'student',
        relocation: 'family',
        family: 'family',
        family_reunification: 'family'
      };
      return map[key] || key;
    };

    preferences.topic = preferences.topic || null;
    preferences.normalizedTopic = normalizeTopic(preferences.topic);
    preferences.country = preferences.country || session?.country || null;
    preferences.requiresTopicDiscovery = !preferences.normalizedTopic;
    return preferences;
  }
  /**
   * Available immigration scenarios
   */
  static getAvailableScenarios() {
    return {
      'canada': {
        name: 'Canada',
        types: {
          'skilled_worker': {
            name: 'Travailleur qualifié',
            description: 'Programme des travailleurs qualifiés du Québec',
            duration: 45,
            questions: 15
          },
          'student': {
            name: 'Étudiant international',
            description: 'Demande de permis d\'études',
            duration: 30,
            questions: 12
          },
          'family_reunification': {
            name: 'Réunification familiale',
            description: 'Parrainage de membre de famille',
            duration: 35,
            questions: 10
          }
        }
      },
      'france': {
        name: 'France',
        types: {
          'work_permit': {
            name: 'Permis de travail',
            description: 'Demande d\'autorisation de travail',
            duration: 40,
            questions: 14
          },
          'student': {
            name: 'Visa étudiant',
            description: 'Demande de visa long séjour étudiant',
            duration: 30,
            questions: 12
          },
          'family': {
            name: 'Regroupement familial',
            description: 'Procédure de regroupement familial',
            duration: 35,
            questions: 11
          }
        }
      },
      'belgium': {
        name: 'Belgique',
        types: {
          'work': {
            name: 'Permis de travail',
            description: 'Demande de permis de travail',
            duration: 35,
            questions: 13
          },
          'student': {
            name: 'Visa étudiant',
            description: 'Demande de visa étudiant',
            duration: 25,
            questions: 10
          }
        }
      }
    };
  }

  /**
   * Create immigration simulation session
   */
  static async createImmigrationSession(userId, sessionData) {
    try {
      const { country, immigrationType, level, personalInfo, voicePreference, bookingType, scheduledDate, questionsData } = sessionData;

      // STRICT LIMIT ENFORCEMENT: Check simulation limit before creating
      let limitCheck;
      try {
        const path = require('path');
        const fs = require('fs');

        const distPath = path.join(__dirname, '../dist/services/simulationLimitService.js');
        let checkSimulationLimit;

        if (fs.existsSync(distPath)) {
          const limitService = require(distPath);
          checkSimulationLimit = limitService.checkSimulationLimit;
        } else {
          const sourcePath = path.join(__dirname, 'simulationLimitService.ts');
          const limitService = await import(sourcePath);
          checkSimulationLimit = limitService.checkSimulationLimit || limitService.default?.checkSimulationLimit;
        }

        if (checkSimulationLimit && typeof checkSimulationLimit === 'function') {
          limitCheck = await checkSimulationLimit(userId);
        } else {
          throw new Error('checkSimulationLimit function not found');
        }
      } catch (error) {
        console.error('❌ Failed to import/use simulationLimitService:', error?.message);
        // Set default that allows creation if service unavailable
        limitCheck = {
          canCreate: true,
          remaining: 999,
          maxSimulations: 999,
          subscriptionTier: 'FREE'
        };
      }

      // Check limit (essential for simulation restrictions)
      if (limitCheck && !limitCheck.canCreate) {
        throw new ValidationError(
          limitCheck.error || `Vous avez atteint votre limite de simulations (${limitCheck.maxSimulations}) pour cette période.`
        );
      }

      // Check if user exists
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { subscriptionTier: true }
      });

      if (!user) {
        throw new ValidationError('Utilisateur non trouvé');
      }

      // Additional limit check
      if (!limitCheck.canCreate) {
        throw new ValidationError(
          limitCheck.error || `Vous avez atteint votre limite de simulations (${limitCheck.maxSimulations}) pour cette période.`
        );
      }

      const scenarios = this.getAvailableScenarios();
      if (!scenarios[country] || !scenarios[country].types[immigrationType]) {
        throw new ValidationError('Invalid country or immigration type');
      }

      const scenario = scenarios[country].types[immigrationType];

      // Store questionsData for VAPI function calls (will fetch from question bank dynamically)
      // For now, generate basic questions structure
      const questions = await this.generateInterviewQuestions(country, immigrationType, level, personalInfo);

      // FAST CREATION - Use current time for immediate access (like working version)
      // But still allow manual scheduling if provided
      let scheduledDateTime = new Date();
      if (bookingType === 'MANUAL' && scheduledDate) {
        scheduledDateTime = new Date(scheduledDate);
      }

      // Store voice preference details in questionsData (for VAPI to access)
      // Merge incoming questionsData with voiceId - ensure voiceId is always set
      const voiceIdToUse = voicePreference || 'france_female_1';

      // Get the actual voice name from vapiService
      const { default: vapiService } = require('./vapiService');
      const selectedVoice = vapiService.getVoiceById(voiceIdToUse);

      const questionsDataStored = {
        voiceId: voiceIdToUse, // This is the actual voice ID selected by user (e.g., 'france_male_1')
        voiceName: selectedVoice?.name || null, // Store actual voice name (e.g., "Denise (France)")
        country: country.toUpperCase(),
        topic: immigrationType,
        bookingType,
        ...(questionsData || {})
      };

      // Override voiceId if it was passed in questionsData (but prioritize voicePreference parameter)
      if (questionsData && questionsData.voiceId && !voicePreference) {
        questionsDataStored.voiceId = questionsData.voiceId;
      }

      // Store all booking metadata in personalInfo JSON since ImmigrationSimulation schema doesn't have these fields
      const personalInfoWithMetadata = {
        ...(personalInfo || {}),
        scheduledDate: scheduledDateTime ? scheduledDateTime.toISOString() : null,
        voicePreference: voicePreference || questionsDataStored.voiceId || 'france_female_1', // Store the voice ID for easy access
        bookingType: bookingType || 'AUTO',
        questionsData: questionsDataStored // Store full questionsData object with voiceId for VAPI
      };

      console.log('💾 Storing voice preference in immigration simulation:', {
        voicePreference,
        questionsDataStored,
        personalInfoWithMetadata: {
          scheduledDate: personalInfoWithMetadata.scheduledDate,
          voicePreference: personalInfoWithMetadata.voicePreference,
          bookingType: personalInfoWithMetadata.bookingType,
          questionsData: personalInfoWithMetadata.questionsData
        }
      });

      // Create session in database - store scheduledDate and voicePreference in dedicated fields
      // Note: ImmigrationSimulation doesn't have questionsData field (unlike VoiceSimulation)
      // Store questionsData in personalInfo JSON instead
      const session = await prisma.immigrationSimulation.create({
        data: {
          userId,
          country: country.toUpperCase(),
          immigrationType,
          level: level || 'B1',
          status: bookingType === 'AUTO' ? 'SCHEDULED' : 'SCHEDULED', // Use SCHEDULED for both
          scheduledDate: scheduledDateTime, // Store in dedicated field
          voicePreference: voicePreference || questionsDataStored.voiceId || 'france_female_1', // Store in dedicated field (REQUIRED by frontend)
          personalInfo: JSON.stringify(personalInfoWithMetadata), // questionsData and bookingType stored here
          questions: JSON.stringify(questions),
          responses: JSON.stringify({}),
          currentQuestionIndex: 0,
          duration: 300, // 5 minutes
          createdAt: new Date()
        }
      });

      // Email sending (optional - can be async/non-blocking)
      try {
        const userForEmail = await prisma.user.findUnique({
          where: { id: userId },
          select: {
            firstName: true,
            lastName: true,
            email: true,
            subscriptionTier: true
          }
        });

        if (userForEmail) {
          const personalInfoParsed = typeof session.personalInfo === 'string'
            ? JSON.parse(session.personalInfo)
            : session.personalInfo;

          // Send email asynchronously (don't block response)
          this.sendBookingConfirmation({
            ...session,
            user: userForEmail,
            country,
            immigrationType,
            scheduledDate: scheduledDateTime,
            voicePreference: personalInfoParsed.voicePreference || voicePreference || 'france_female_1',
            questionsData: personalInfoParsed.questionsData || questionsDataStored
          }).catch(emailError => {
            console.error('Email sending failed (non-blocking):', emailError);
          });
        }
      } catch (emailError) {
        // Don't fail booking if email fails
        console.warn('Email sending error (non-blocking):', emailError);
      }

      logger.info('Immigration simulation session created', {
        sessionId: session.id,
        userId,
        country,
        immigrationType,
        questionCount: questions.length
      });

      return {
        id: session.id,
        country,
        immigrationType,
        scenario: scenario.name,
        description: scenario.description,
        status: 'SCHEDULED', // Always SCHEDULED (will be marked EXPIRED by cron if past)
        duration: 300,
        totalQuestions: questions.length,
        welcomeMessage: this.generateWelcomeMessage(country, immigrationType, level),
        scheduledDate: scheduledDateTime
      };
    } catch (error) {
      logger.error('Failed to create immigration session', { userId, sessionData, error });
      throw error;
    }
  }

  /**
   * Generate interview questions using Gemini AI
   */
  static async generateInterviewQuestions(country, immigrationType, level, personalInfo) {
    try {
      const response = await geminiApiManager.makeRequest(async (model) => {
        const prompt = `
        Génère des questions d'entretien d'immigration pour:
        - Pays: ${country}
        - Type: ${immigrationType}
        - Niveau français: ${level}
        - Informations personnelles: ${JSON.stringify(personalInfo || {})}

        Crée 12-15 questions progressives d'entretien d'immigration réalistes.
        Les questions doivent être posées par un agent d'immigration.

        Format JSON:
        {
          "questions": [
            {
              "id": "q1",
              "category": "personal_info",
              "question": "Bonjour, pouvez-vous vous présenter et me dire votre nom complet?",
              "expectedElements": ["nom", "prénom", "politesse"],
              "difficulty": "easy",
              "points": 5,
              "followUpQuestions": ["Quelle est votre date de naissance?"]
            },
            {
              "id": "q2", 
              "category": "motivation",
              "question": "Pourquoi souhaitez-vous immigrer au ${country}?",
              "expectedElements": ["motivation claire", "projets", "connaissance du pays"],
              "difficulty": "medium",
              "points": 10,
              "followUpQuestions": ["Avez-vous déjà visité le ${country}?"]
            }
          ]
        }

        Catégories de questions:
        - personal_info: Informations personnelles
        - motivation: Motivations et projets
        - professional: Expérience professionnelle
        - language: Compétences linguistiques
        - integration: Intégration et adaptation
        - legal: Aspects légaux et administratifs

        Difficulté progressive: easy → medium → hard
        Questions authentiques d'entretien d'immigration.
        Adapte le vocabulaire au niveau ${level}.

        Réponds UNIQUEMENT avec le JSON valide.
        `;

        const result = await model.generateContent(prompt);
        const response = await result.response;
        const text = response.text();

        const jsonMatch = text.match(/\{[\s\S]*\}/);
        if (!jsonMatch) {
          throw new Error('No JSON found in Gemini response');
        }

        const questionsData = JSON.parse(jsonMatch[0]);

        if (!questionsData.questions || !Array.isArray(questionsData.questions)) {
          throw new Error('Invalid questions format from Gemini');
        }

        return questionsData.questions;
      });

      return response || this.getDefaultQuestions(country, immigrationType);
    } catch (error) {
      logger.error('Failed to generate immigration questions', { country, immigrationType, error });
      return this.getDefaultQuestions(country, immigrationType);
    }
  }

  /**
   * Start immigration interview session
   */
  static async startSession(sessionId, userId) {
    try {
      // Always fetch the latest session state first so we can decide whether to resume or start fresh
      const existingSession = await prisma.immigrationSimulation.findFirst({
        where: { id: sessionId, userId },
        select: {
          id: true,
          status: true,
          duration: true,
          questions: true,
          currentQuestionIndex: true,
          startedAt: true,
          vapiSessionId: true,
          vapiAssistantId: true,
          country: true,
          immigrationType: true,
          level: true,
          personalInfo: true,
          questionsData: true
        }
      });

      if (!existingSession) {
        throw new NotFoundError('Immigration session not found');
      }

      if (existingSession.status === 'ACTIVE') {
        let assistantId = existingSession.vapiAssistantId || null;
        let callId = existingSession.vapiSessionId || null;

        // FIX: Check if callId is placeholder (like voice simulation resilience fix)
        const placeholderCallId = callId && callId.startsWith('web-call-') ? callId : null;
        const hasRecoverableCall = !callId || !!placeholderCallId;

        // If assistant info is missing OR only placeholder exists, allow restart (like voice simulation)
        if ((!assistantId || !callId) || (hasRecoverableCall && placeholderCallId)) {
          if (hasRecoverableCall && placeholderCallId) {
            logger.warn('⚠️ Immigration session ACTIVE but only placeholder callId - allowing restart', {
              sessionId,
              assistantId,
              callId: placeholderCallId
            });
            // Clean up placeholder records
            try {
              const { prisma: prismaInstance } = require('../database/connection');
              await prismaInstance.vapiCall.deleteMany({ where: { callId: placeholderCallId } });
              await prismaInstance.vapiActiveSession.deleteMany({ where: { callId: placeholderCallId } });
            } catch (cleanupError) {
              logger.warn('Failed to cleanup placeholder records:', cleanupError);
            }
          } else {
            logger.warn('Immigration session ACTIVE but missing VAPI info - resetting to SCHEDULED', {
              sessionId,
              assistantId,
              callId
            });
          }
          await prisma.immigrationSimulation.update({
            where: { id: sessionId },
            data: {
              status: 'SCHEDULED',
              vapiSessionId: null,
              vapiAssistantId: null,
              startedAt: null
            }
          });
          activeImmigrationSessions.delete(sessionId);
          existingSession.status = 'SCHEDULED';
        } else {
          const activeSession = activeImmigrationSessions.get(sessionId);
          let parsedQuestions = [];
          try {
            parsedQuestions = JSON.parse(existingSession.questions || '[]');
          } catch (e) {
            logger.warn('Failed to parse questions when resuming session:', e);
          }

          const sessionPreferences = ImmigrationSimulationService.extractSessionPreferences(existingSession);
          const needsTopicDiscovery = !sessionPreferences?.normalizedTopic;

          // Rehydrate active session if missing
          if (!activeSession) {
            activeImmigrationSessions.set(sessionId, {
              simulationId: sessionId,
              userId,
              assistantId,
              callId,
              country: existingSession.country,
              immigrationType: existingSession.immigrationType,
              topic: sessionPreferences.normalizedTopic || sessionPreferences.topic || existingSession.immigrationType,
              askedQuestions: new Map(),
              questionResponses: new Map(),
              currentLevel: existingSession.level || 'B1',
              questionCount: existingSession.currentQuestionIndex || 0,
              performanceScores: {
                relevance: [],
                completeness: [],
                clarity: [],
                language: [],
                credibility: []
              },
              preferences: sessionPreferences,
              startTime: existingSession.startedAt || new Date(),
              needsTopicDiscovery,
              topicDiscoveryCompleted: !needsTopicDiscovery,
              topicCaptureAsked: false
            });
          }

          const effectiveSession = activeSession || activeImmigrationSessions.get(sessionId);
          return {
            id: existingSession.id,
            status: 'ACTIVE',
            resumed: true,
            assistant: { id: assistantId },
            call: { id: callId },
            currentQuestionIndex: effectiveSession?.questionCount || existingSession.currentQuestionIndex || 0,
            totalQuestions: parsedQuestions.length,
            timeRemaining: existingSession.duration,
            startedAt: existingSession.startedAt,
            message: 'Simulation already active - reusing session'
          };
        }
      }

      if (['COMPLETED', 'EVALUATING', 'CANCELLED'].includes(existingSession.status)) {
        throw new ValidationError(
          `Simulation cannot be started because it is already ${existingSession.status.toLowerCase()}`
        );
      }

      // Use transaction to prevent race conditions when multiple users click simultaneously
      // Retry logic for transaction timeouts
      const maxRetries = 3;
      let lastError;
      let session = null;

      for (let attempt = 1; attempt <= maxRetries; attempt++) {
        try {
          const result = await prisma.$transaction(async (tx) => {
            // Lock the simulation row and check status atomically
            const session = await tx.immigrationSimulation.findFirst({
              where: { id: sessionId, userId }
            });

            if (!session) {
              throw new NotFoundError('Immigration session not found');
            }

            // Check status atomically - prevents race conditions
            // If status is ACTIVE, return the existing session instead of erroring
            if (session.status === 'ACTIVE') {
              // Session is already active - return it for resume
              let activeSession = activeImmigrationSessions.get(sessionId);

              // If server restarted and active session cache is empty, rehydrate minimal state
              if (!activeSession) {
                const sessionPreferences = ImmigrationSimulationService.extractSessionPreferences(session);
                activeSession = {
                  simulationId: sessionId,
                  userId,
                  assistantId: session.vapiAssistantId || null,
                  callId: session.vapiSessionId || null,
                  country: session.country,
                  immigrationType: session.immigrationType,
                  topic: sessionPreferences.normalizedTopic || sessionPreferences.topic || session.immigrationType,
                  askedQuestions: new Map(),
                  questionResponses: new Map(),
                  currentLevel: session.level || 'B1',
                  questionCount: session.currentQuestionIndex || 0,
                  performanceScores: {
                    relevance: [],
                    completeness: [],
                    clarity: [],
                    language: [],
                    credibility: []
                  },
                  preferences: sessionPreferences,
                  startTime: session.startedAt || new Date()
                };
                activeImmigrationSessions.set(sessionId, activeSession);
              }
              let parsedQuestions = [];
              try {
                parsedQuestions = JSON.parse(session.questions || '[]');
              } catch (e) {
                logger.warn('Failed to parse questions when resuming in transaction:', e);
              }

              const assistantId = activeSession?.assistantId || session.vapiAssistantId || null;
              const callId = activeSession?.callId || session.vapiSessionId || null;

              return {
                simulation: session,
                resumed: true,
                assistant: assistantId ? { id: assistantId } : null,
                call: callId ? { id: callId } : null,
                currentQuestionIndex: activeSession?.questionCount || 0,
                totalQuestions: parsedQuestions.length
              };
            }

            if (session.status !== 'SCHEDULED') {
              throw new ValidationError(`Simulation is not in scheduled status. Current status: ${session.status}`);
            }

            // Immediately update status to ACTIVE to prevent duplicate starts
            // This acts as a distributed lock for concurrent requests
            const updatedSimulation = await tx.immigrationSimulation.update({
              where: {
                id: sessionId,
                status: 'SCHEDULED' // Only update if still SCHEDULED (optimistic locking)
              },
              data: {
                status: 'ACTIVE' // Lock the simulation
              }
            });

            if (!updatedSimulation) {
              throw new ValidationError('Simulation was already started by another request');
            }

            return { simulation: updatedSimulation };
          }, {
            timeout: 30000, // Increased to 30 seconds for better reliability
            isolationLevel: 'ReadCommitted' // Changed from Serializable to ReadCommitted for better performance
          });

          // Success - break out of retry loop
          // Check if this is a resumed session (ACTIVE status)
          if (result.resumed) {
            // Return the resumed session data immediately
            return {
              id: result.simulation.id,
              status: 'ACTIVE',
              resumed: true,
              assistant: result.assistant,
              call: result.call,
              currentQuestionIndex: result.currentQuestionIndex,
              totalQuestions: result.totalQuestions,
              timeRemaining: result.simulation.duration,
              startedAt: result.simulation.startedAt,
              message: 'Simulation already active - reusing session'
            };
          }

          session = result.simulation;
          break;
        } catch (error) {
          lastError = error;

          // Check if it's a transaction timeout error
          const isTransactionError = error?.message?.includes('Unable to start a transaction') ||
            error?.message?.includes('Transaction API error') ||
            error?.code === 'P2024' ||
            error?.code === 'P1008';

          if (isTransactionError && attempt < maxRetries) {
            const delay = Math.min(1000 * Math.pow(2, attempt - 1), 5000); // Exponential backoff, max 5s
            logger.warn(`Transaction timeout (attempt ${attempt}/${maxRetries}), retrying in ${delay}ms...`, error?.message);
            await new Promise(resolve => setTimeout(resolve, delay));
            continue;
          }

          // For non-transaction errors or final attempt, throw immediately
          throw error;
        }
      }

      // If we exhausted all retries, throw the last error
      if (!session) {
        throw lastError || new Error('Failed to start transaction after retries');
      }

      // Get VAPI service
      // Use require() for CommonJS compatibility with vapiService.js wrapper
      const vapiService = require("./vapiService").default;

      // Get voice ID from personalInfo.questionsData (where it's stored)
      let voiceId = null;

      // First try to extract from personalInfo JSON
      if (session.personalInfo) {
        try {
          const personalInfoParsed = typeof session.personalInfo === 'string'
            ? JSON.parse(session.personalInfo)
            : session.personalInfo;

          if (personalInfoParsed.questionsData) {
            const questionsData = typeof personalInfoParsed.questionsData === 'string'
              ? JSON.parse(personalInfoParsed.questionsData)
              : personalInfoParsed.questionsData;
            voiceId = questionsData.voiceId;
          }

          // Also check voicePreference in personalInfo
          if (!voiceId && personalInfoParsed.voicePreference) {
            voiceId = personalInfoParsed.voicePreference;
          }
        } catch (e) {
          console.warn('Failed to parse personalInfo for voiceId in startSession:', e);
        }
      }

      // Fallback: try old questionsData field (for backward compatibility)
      if (!voiceId && session.questionsData) {
        try {
          const questionsData = typeof session.questionsData === 'string'
            ? JSON.parse(session.questionsData)
            : session.questionsData;
          voiceId = questionsData.voiceId;
        } catch (e) {
          console.warn('Failed to parse questionsData:', e);
        }
      }

      // Final fallback to default
      if (!voiceId) {
        voiceId = 'france_female_1'; // Default voice
        console.warn('⚠️ No voiceId found, using default:', voiceId);
      }

      const sessionPreferences = ImmigrationSimulationService.extractSessionPreferences(session);
      const needsTopicDiscovery = !sessionPreferences?.normalizedTopic;

      console.log('🎤 Using voice for immigration simulation:', {
        voiceId,
        sessionId,
        hasPersonalInfo: !!session.personalInfo,
        topic: sessionPreferences.normalizedTopic || sessionPreferences.topic
      });

      // Get questions from question bank (will be fetched dynamically via function calls)
      const questions = JSON.parse(session.questions || '[]');

      // FIXED: Use existing working assistant instead of creating new ones
      let assistant;
      let call;
      try {
        // Use the same working assistant ID that works in VAPI dashboard
        const WORKING_ASSISTANT_ID = 'b5a20c2b-8cb7-4c0b-843a-2b6480e94c49';

        console.log('🎤 Using existing working VAPI assistant for immigration:', WORKING_ASSISTANT_ID);

        assistant = { id: WORKING_ASSISTANT_ID };

        // Start VAPI web call (frontend Web SDK will handle the actual call)
        call = await vapiService.startWebCall(sessionId, WORKING_ASSISTANT_ID, 'immigration');
      } catch (vapiError) {
        // If VAPI fails, revert simulation status to SCHEDULED
        await prisma.immigrationSimulation.update({
          where: { id: sessionId },
          data: { status: 'SCHEDULED' }
        });

        // Re-throw with more context
        throw new Error(
          `Failed to start VAPI call: ${vapiError.message || 'Unknown error'}. ` +
          `This may be due to rate limiting. Please try again in a moment.`
        );
      }

      // FIX: Create active session with voiceId tracking (like voice simulation)
      const activeSession = {
        simulationId: sessionId,
        userId: userId,
        assistantId: assistant.id,
        callId: call.id,
        voiceId: voiceId, // FIX: Store voiceId for tracking
        country: session.country,
        immigrationType: session.immigrationType,
        topic: sessionPreferences.normalizedTopic || sessionPreferences.topic || session.immigrationType,
        askedQuestions: new Map(), // Track questions asked: questionId -> question data
        questionResponses: new Map(), // Track responses: questionId -> {question, response, analysis}
        currentLevel: session.level || 'B1', // Start with simulation level
        questionCount: 0,
        performanceScores: {
          relevance: [],
          completeness: [],
          clarity: [],
          language: [],
          credibility: []
        },
        preferences: sessionPreferences,
        startTime: new Date(),
        needsTopicDiscovery,
        topicDiscoveryCompleted: !needsTopicDiscovery,
        topicCaptureAsked: false
      };

      // Store active session for function calls
      activeImmigrationSessions.set(sessionId, activeSession);

      // FIX: Update personalInfo with voiceId if not already stored (like voice simulation)
      if (session.personalInfo) {
        try {
          const personalInfoParsed = typeof session.personalInfo === 'string'
            ? JSON.parse(session.personalInfo)
            : session.personalInfo;

          if (!personalInfoParsed.questionsData) {
            personalInfoParsed.questionsData = {};
          }
          if (!personalInfoParsed.questionsData.voiceId) {
            personalInfoParsed.questionsData.voiceId = voiceId;
            await prisma.immigrationSimulation.update({
              where: { id: sessionId },
              data: {
                personalInfo: JSON.stringify(personalInfoParsed)
              }
            });
          }
        } catch (e) {
          console.warn('Failed to update personalInfo with voiceId:', e);
        }
      }

      // Update session with VAPI info (status already ACTIVE from transaction)
      const updatedSession = await prisma.immigrationSimulation.update({
        where: { id: sessionId },
        data: {
          startedAt: new Date(),
          vapiSessionId: call.id,
          vapiAssistantId: assistant.id
          // Status is already ACTIVE from the transaction above
        }
      });

      logger.info('Immigration interview started with VAPI', {
        sessionId,
        userId,
        assistantId: assistant.id,
        callId: call.id,
        country: session.country,
        immigrationType: session.immigrationType,
        startingLevel: activeSession.currentLevel
      });

      return {
        id: updatedSession.id,
        status: 'ACTIVE',
        assistant: assistant,
        call: call,
        vapiSessionId: call.id,
        vapiAssistantId: assistant.id,
        currentQuestionIndex: 0,
        totalQuestions: questions.length,
        timeRemaining: session.duration // Already in seconds
      };
    } catch (error) {
      logger.error('Failed to start immigration session', { sessionId, userId, error });
      throw error;
    }
  }

  /**
   * Process user response and generate AI follow-up
   */
  static async processResponse(sessionId, userId, responseData) {
    try {
      const { questionId, response, timeSpent } = responseData;

      const session = await prisma.immigrationSimulation.findFirst({
        where: { id: sessionId, userId, status: 'IN_PROGRESS' }
      });

      if (!session) {
        throw new NotFoundError('Active immigration session not found');
      }

      let activeSession = activeImmigrationSessions.get(sessionId);

      // Safely end the VAPI call using persisted callId (handles restarts)
      const callId = session.vapiSessionId || activeSession?.callId;
      if (callId && !callId.startsWith('web-call-')) {
        try {
          const vapiService = require("./vapiService").default;
          await vapiService.endCall(callId);
        } catch (callError) {
          logger.warn('⚠️ Failed to end VAPI call for immigration session', {
            sessionId,
            callId,
            error: callError?.message || callError
          });
        }
      }

      const questions = JSON.parse(session.questions);
      const responses = JSON.parse(session.responses);

      const currentQuestion = questions.find(q => q.id === questionId);
      if (!currentQuestion) {
        throw new NotFoundError('Question not found');
      }

      // Analyze response using Gemini AI
      const analysis = await this.analyzeResponse(currentQuestion, response, session.level);

      // Store response
      responses[questionId] = {
        response,
        timeSpent,
        submittedAt: new Date(),
        analysis
      };

      // Determine next question or follow-up
      const nextAction = await this.determineNextAction(
        currentQuestion,
        response,
        analysis,
        questions,
        session.currentQuestionIndex
      );

      // Update session
      await prisma.immigrationSimulation.update({
        where: { id: sessionId },
        data: {
          responses: JSON.stringify(responses),
          currentQuestionIndex: nextAction.nextIndex,
          timeRemaining: Math.max(0, session.timeRemaining - timeSpent)
        }
      });

      logger.info('Immigration response processed', {
        sessionId,
        userId,
        questionId,
        score: analysis.score
      });

      return {
        analysis,
        feedback: nextAction.feedback,
        nextQuestion: nextAction.nextQuestion,
        isFollowUp: nextAction.isFollowUp,
        progress: {
          current: nextAction.nextIndex,
          total: questions.length,
          percentage: Math.round((nextAction.nextIndex / questions.length) * 100)
        }
      };
    } catch (error) {
      logger.error('Failed to process immigration response', { sessionId, userId, responseData, error });
      throw error;
    }
  }

  /**
   * Analyze user response using Gemini AI
   * This MUST use AI - never returns mock data unless AI completely fails
   */
  static async analyzeResponse(question, userResponse, level) {
    let attemptCount = 0;
    const maxAttempts = 3;

    while (attemptCount < maxAttempts) {
      try {
        attemptCount++;
        logger.info(`🤖 AI Analysis attempt ${attemptCount}/${maxAttempts}`, {
          questionId: question?.id,
          level,
          responseLength: userResponse?.length
        });

        const response = await geminiApiManager.makeRequest(async (model) => {
          const prompt = `
        Tu es un agent d'immigration expérimenté chargé d'évaluer les réponses d'un candidat lors d'un entretien d'immigration.

        QUESTION POSÉE: "${question.question}"
        ÉLÉMENTS ATTENDUS DANS LA RÉPONSE: ${JSON.stringify(question.expectedElements || [])}
        RÉPONSE DU CANDIDAT: "${userResponse}"
        NIVEAU DE FRANÇAIS ATTENDU: ${level}

        ÉVALUATION REQUISE:
        Tu dois évaluer cette réponse selon CINQ critères précis (score de 0 à 100 pour chaque):

        1. PERTINENCE (relevance):
           - La réponse répond-elle directement à la question posée?
           - Les informations sont-elles pertinentes au contexte d'immigration?
           - Score: 0-100 avec commentaire détaillé

        2. COMPLÉTUDE (completeness):
           - Tous les éléments attendus sont-ils présents?
           - Des informations importantes manquent-elles?
           - Score: 0-100 avec commentaire détaillé

        3. CLARTÉ ET COHÉRENCE (clarity):
           - La réponse est-elle claire et bien structurée?
           - Les idées sont-elles logiquement organisées?
           - Score: 0-100 avec commentaire détaillé

        4. NIVEAU DE FRANÇAIS (language):
           - Grammaire et conjugaison correctes
           - Vocabulaire approprié au niveau ${level}
           - Expression naturelle et fluide
           - Score: 0-100 avec commentaire détaillé

        5. CRÉDIBILITÉ (credibility):
           - Les informations semblent-elles crédibles et cohérentes?
           - Le projet d'immigration est-il réaliste?
           - Score: 0-100 avec commentaire détaillé

        FORMAT JSON OBLIGATOIRE (pas de texte avant ou après):
        {
          "score": 85,
          "maxScore": 100,
          "criteria": {
            "relevance": {"score": 90, "comment": "Répond bien à la question avec des informations pertinentes"},
            "completeness": {"score": 80, "comment": "Manque quelques détails importants"},
            "clarity": {"score": 85, "comment": "Expression claire et bien structurée"},
            "language": {"score": 80, "comment": "Bon niveau de français pour le niveau ${level}"},
            "credibility": {"score": 90, "comment": "Réponse crédible et cohérente"}
          },
          "strengths": ["Réponse structurée", "Motivation claire", "Bon niveau de français"],
          "improvements": ["Ajouter plus de détails", "Préciser les dates", "Enrichir le vocabulaire"],
          "followUpNeeded": true,
          "suggestedFollowUp": "Pouvez-vous me donner plus de détails sur votre projet professionnel au ${question.country || 'pays de destination'}?"
        }

        IMPORTANT:
        - Sois professionnel mais bienveillant dans l'évaluation
        - Adapte tes critères au niveau ${level}
        - Les scores doivent refléter VRAIMENT la qualité de la réponse (pas de scores fictifs)
        - Réponds UNIQUEMENT avec le JSON valide, rien d'autre
        `;

          const result = await model.generateContent(prompt);
          const response = await result.response;
          const text = response.text();

          // Extract JSON from response
          const jsonMatch = text.match(/\{[\s\S]*\}/);
          if (!jsonMatch) {
            logger.error('❌ No JSON found in Gemini response', {
              text: text.substring(0, 200),
              attempt: attemptCount
            });
            throw new Error('No JSON found in Gemini response');
          }

          const parsedResponse = JSON.parse(jsonMatch[0]);

          // Validate the response structure
          if (!parsedResponse.score || !parsedResponse.criteria) {
            logger.error('❌ Invalid AI response structure', { parsedResponse, attempt: attemptCount });
            throw new Error('Invalid AI response structure');
          }

          logger.info(`✅ AI Analysis successful (attempt ${attemptCount})`, {
            score: parsedResponse.score,
            criteriaCount: Object.keys(parsedResponse.criteria).length
          });

          return parsedResponse;
        });

        // Verify we got a valid response
        if (!response || !response.score) {
          throw new Error('Invalid AI response: missing score');
        }

        // Success - return AI analysis
        return response;

      } catch (error) {
        logger.error(`❌ AI Analysis failed (attempt ${attemptCount}/${maxAttempts})`, {
          error: error.message,
          questionId: question?.id,
          level,
          stack: error.stack
        });

        // If this is the last attempt, we must throw or return a clear error
        if (attemptCount >= maxAttempts) {
          logger.error('🚨 AI Analysis completely failed after all attempts', {
            question: question?.question,
            userResponse: userResponse?.substring(0, 100),
            level
          });

          // Return default only as absolute last resort - but log a warning
          // In production, you might want to throw an error instead
          logger.warn('⚠️ Using fallback analysis - AI analysis failed completely');
          return this.getDefaultAnalysis();
        }

        // Wait before retry
        await new Promise(resolve => setTimeout(resolve, 1000 * attemptCount));
      }
    }

    // Should never reach here, but just in case
    logger.error('🚨 AI Analysis failed - using fallback');
    return this.getDefaultAnalysis();
  }

  /**
   * Determine next action (follow-up or next question)
   */
  static async determineNextAction(currentQuestion, userResponse, analysis, questions, currentIndex) {
    // If follow-up is needed and suggested
    if (analysis.followUpNeeded && analysis.suggestedFollowUp) {
      return {
        nextIndex: currentIndex, // Stay on same question
        isFollowUp: true,
        nextQuestion: {
          id: `${currentQuestion.id}_followup`,
          question: analysis.suggestedFollowUp,
          category: currentQuestion.category,
          isFollowUp: true
        },
        feedback: `Score: ${analysis.score}/${analysis.maxScore}. ${analysis.improvements.join(' ')}`
      };
    }

    // Move to next question
    const nextIndex = currentIndex + 1;
    const nextQuestion = nextIndex < questions.length ? questions[nextIndex] : null;

    return {
      nextIndex,
      isFollowUp: false,
      nextQuestion,
      feedback: `Score: ${analysis.score}/${analysis.maxScore}. ${analysis.strengths.join(' ')}`
    };
  }

  /**
   * Complete immigration interview and generate final report
   * Now includes VAPI call results processing (transcript, analysis, etc.)
   */
  static async completeSession(sessionId, userId, callIdOverride = null) {
    try {
      // Look up session in DB to get persisted callId (survives restarts)
      const session = await prisma.immigrationSimulation.findFirst({
        where: { id: sessionId, userId },
        select: {
          id: true,
          userId: true,
          questions: true,
          responses: true,
          country: true,
          immigrationType: true,
          level: true,
          startedAt: true,
          vapiSessionId: true,
          status: true
        }
      });

      if (!session) {
        throw new NotFoundError('Immigration session not found');
      }

      // Get callId from database (real) or in-memory session (fallback)
      const activeSession = activeImmigrationSessions.get(sessionId);
      let callId = callIdOverride || session.vapiSessionId || activeSession?.callId;

      // Validate callIdOverride if provided
      if (callIdOverride) {
        if (callIdOverride.startsWith('web-call-')) {
          throw new Error('Invalid callId format: cannot accept placeholder ID');
        }
        // Vapi uses UUID format for web calls (e.g., "019a9a64-b0cd-7224-986b-285af959b77a")
        // Accept UUID format (36 chars with dashes) OR legacy call_ prefix format
        const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(callIdOverride);
        const isLegacyFormat = callIdOverride.startsWith('call_');
        if (!isUUID && !isLegacyFormat) {
          throw new Error(`Invalid callId format: expected UUID (e.g., "019a9a64-...") or "call_..." but got "${callIdOverride.substring(0, 20)}..."`);
        }
      }

      // FIX: Handle missing/invalid callId gracefully (like voice simulation)
      let useFallbackResults = false;
      if (!callId) {
        logger.warn('⚠️ No callId found - will use fallback results from session data');
        useFallbackResults = true;
      } else if (callId.startsWith('web-call-')) {
        logger.warn('⚠️ Placeholder callId detected - will use fallback results from session data');
        useFallbackResults = true;
      } else {
        // Validate callId format
        const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(callId);
        const isLegacyFormat = callId.startsWith('call_');
        if (!isUUID && !isLegacyFormat) {
          logger.warn(`⚠️ Invalid callId format: "${callId.substring(0, 20)}..." - will use fallback results`);
          useFallbackResults = true;
        }
      }

      // If no valid callId, use fallback results (don't throw error)
      if (useFallbackResults) {
        logger.info('📊 Generating fallback results from session data (no valid VAPI callId)');
        const questions = JSON.parse(session.questions || '[]');
        const responses = JSON.parse(session.responses || '{}');
        const storedResults = this.calculateFinalResults(questions, responses);
        const finalReport = await this.generateImmigrationReport(session, storedResults);

        await prisma.immigrationSimulation.update({
          where: { id: sessionId },
          data: {
            status: 'COMPLETED',
            aiEvaluationStatus: 'COMPLETED',
            finalScore: storedResults.totalScore || null,
            finalReport: JSON.stringify(finalReport) || null
          }
        });

        activeImmigrationSessions.delete(sessionId);

        return {
          status: 'COMPLETED',
          ...storedResults,
          report: finalReport,
          message: 'Immigration simulation completed with fallback results (VAPI callId not available)'
        };
      }

      if (callIdOverride && session.vapiSessionId !== callIdOverride) {
        await prisma.immigrationSimulation.update({
          where: { id: sessionId },
          data: {
            vapiSessionId: callIdOverride
          }
        });
        callId = callIdOverride;
      }
      if (callIdOverride && activeSession) {
        activeSession.callId = callIdOverride;
        activeImmigrationSessions.set(sessionId, activeSession);
      }

      // Process VAPI call results if real callId exists
      let vapiResults = null;
      // Vapi uses UUID format for web calls - check if it's a valid callId (UUID or call_ prefix)
      const isUUID = callId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(callId);
      const isLegacyFormat = callId && callId.startsWith('call_');
      if (callId && (isUUID || isLegacyFormat)) {
        try {
          // End VAPI call first
          const vapiService = require("./vapiService").default;
          try {
            await vapiService.endCall(callId);
            logger.info('✅ VAPI call ended successfully', { sessionId, callId });
          } catch (endError) {
            logger.warn('⚠️ Failed to end VAPI call (continuing with analysis):', {
              sessionId,
              callId,
              error: endError?.message || endError
            });
          }

          // Process VAPI call results (transcript, analysis, etc.)
          vapiResults = await vapiService.processImmigrationCallResults(callId, sessionId);
          logger.info('✅ VAPI call results processed', {
            sessionId,
            callId,
            hasTranscript: !!vapiResults?.callData?.transcript,
            overallScore: vapiResults?.overallScore
          });
        } catch (vapiError) {
          logger.warn('⚠️ Failed to process VAPI call results (using stored data only):', {
            sessionId,
            callId,
            error: vapiError?.message || vapiError
          });
          // Continue with stored data only if VAPI processing fails
        }
      } else {
        logger.info('ℹ️ No real VAPI callId found, using stored questions/responses only', {
          sessionId,
          callId: callId || 'none'
        });
      }

      const questions = JSON.parse(session.questions || '[]');
      const responses = JSON.parse(session.responses || '{}');

      // Calculate final results from stored questions/responses
      const storedResults = this.calculateFinalResults(questions, responses);

      // Merge VAPI results with stored results if available
      let finalResults = storedResults;
      let finalReport;

      if (vapiResults && vapiResults.overallScore > 0) {
        // Merge VAPI analysis with stored results
        // VAPI provides more comprehensive analysis from actual conversation
        finalResults = {
          ...storedResults,
          // Use VAPI scores if available, otherwise use stored scores
          totalScore: vapiResults.overallScore || storedResults.totalScore,
          relevanceScore: vapiResults.relevanceScore || storedResults.relevanceScore || 0,
          completenessScore: vapiResults.completenessScore || storedResults.completenessScore || 0,
          clarityScore: vapiResults.clarityScore || storedResults.clarityScore || 0,
          languageScore: vapiResults.languageScore || storedResults.languageScore || 0,
          credibilityScore: vapiResults.credibilityScore || storedResults.credibilityScore || 0,
          // Include VAPI transcript and detailed analysis
          vapiAnalysis: {
            transcript: vapiResults.callData?.transcript || '',
            detailedAnalysis: vapiResults.detailedAnalysis || {},
            strengths: vapiResults.detailedAnalysis?.strengths || [],
            weaknesses: vapiResults.detailedAnalysis?.weaknesses || [],
            comprehensiveFeedback: vapiResults.feedback || vapiResults.detailedAnalysis?.comprehensiveFeedback || ''
          }
        };

        // Generate enhanced report with VAPI data
        finalReport = await this.generateImmigrationReport(session, finalResults);
      } else {
        // Use stored data only
        finalReport = await this.generateImmigrationReport(session, storedResults);
      }

      // Update session
      // Update status to EVALUATING (call ended, waiting for AI evaluation)
      // Simulation is only valid once AI evaluation completes (universal law)
      const endedAt = new Date();
      await prisma.immigrationSimulation.update({
        where: { id: sessionId },
        data: {
          status: 'EVALUATING',
          aiEvaluationStatus: 'IN_PROGRESS',
          aiEvaluationStartedAt: endedAt,
          completedAt: endedAt // Store actual end time for access control
        }
      });

      // After AI evaluation completes (results and report generated), mark as COMPLETED
      const evaluationCompletedAt = new Date();
      await prisma.immigrationSimulation.update({
        where: { id: sessionId },
        data: {
          status: 'COMPLETED', // Only valid after AI evaluation completes
          aiEvaluationStatus: 'COMPLETED',
          aiEvaluationCompletedAt: evaluationCompletedAt,
          finalScore: finalResults.totalScore || null,
          finalReport: JSON.stringify(finalReport) || null,
          // Save all detailed scores (aligned with VoiceSimulation)
          overallScore: vapiResults?.overallScore || finalResults.totalScore || null,
          // Immigration-specific scores
          relevanceScore: vapiResults?.relevanceScore || finalResults.relevanceScore || null,
          completenessScore: vapiResults?.completenessScore || finalResults.completenessScore || null,
          clarityScore: vapiResults?.clarityScore || finalResults.clarityScore || null,
          credibilityScore: vapiResults?.credibilityScore || finalResults.credibilityScore || null,
          // Language metrics (aligned with VoiceSimulation)
          fluencyScore: vapiResults?.fluencyScore || null,
          grammarScore: vapiResults?.grammarScore || null,
          vocabularyScore: vapiResults?.vocabularyScore || null,
          pronunciationScore: vapiResults?.pronunciationScore || null,
          coherenceScore: vapiResults?.coherenceScore || null,
          tensesScore: vapiResults?.tensesScore || null,
          detectedTenses: vapiResults?.detectedTenses || [],
          tenseErrors: vapiResults?.tenseErrors || [],
          // Store detailed results data
          resultsData: vapiResults?.detailedAnalysis ? JSON.parse(JSON.stringify(vapiResults.detailedAnalysis)) : null,
          feedback: vapiResults?.feedback || null
        }
      });

      // Clean up active session tracking
      if (activeSession) {
        activeImmigrationSessions.delete(sessionId);
        logger.info('✅ Active immigration session cleaned up', {
          sessionId,
          questionsAsked: activeSession.questionCount,
          totalQuestions: activeSession.askedQuestions?.size || 0,
          finalLevel: activeSession.currentLevel
        });
      }

      logger.info('Immigration simulation completed', {
        sessionId,
        userId,
        finalScore: finalResults.totalScore,
        recommendation: finalReport.recommendation,
        questionsAsked: activeSession?.questionCount || Object.keys(responses).length,
        finalLevel: activeSession?.currentLevel || session.level,
        hasVapiResults: !!vapiResults
      });

      return {
        status: 'COMPLETED',
        aiEvaluationStatus: 'COMPLETED',
        completedAt: endedAt,
        aiEvaluationCompletedAt: evaluationCompletedAt,
        ...finalResults,
        report: finalReport,
        sessionSummary: {
          duration: Math.round((new Date() - new Date(session.startedAt)) / 1000 / 60),
          questionsAnswered: Object.keys(responses).length,
          country: session.country,
          immigrationType: session.immigrationType
        },
        vapiAnalysis: vapiResults ? {
          transcript: vapiResults.callData?.transcript || '',
          overallScore: vapiResults.overallScore,
          feedback: vapiResults.feedback
        } : null
      };
    } catch (error) {
      logger.error('Failed to complete immigration session', { sessionId, userId, error });
      throw error;
    }
  }

  /**
   * Update VAPI call ID when frontend receives the real call identifier
   */
  static async updateCallId(sessionId, userId, callId) {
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
        throw new Error(`Invalid callId format: expected UUID (e.g., "019a9a64-...") or "call_..." but got "${callId.substring(0, 20)}..."`);
      }

      const session = await prisma.immigrationSimulation.findFirst({
        where: { id: sessionId, userId }
      });

      if (!session) {
        throw new NotFoundError('Immigration session not found');
      }

      // FIX: Get previous callId and voiceId before updating (like voice simulation)
      const previousCallId = session.vapiSessionId;

      // Extract voiceId from personalInfo (where it's stored)
      let storedVoiceId = null;
      if (session.personalInfo) {
        try {
          const personalInfoParsed = typeof session.personalInfo === 'string'
            ? JSON.parse(session.personalInfo)
            : session.personalInfo;
          storedVoiceId = personalInfoParsed?.questionsData?.voiceId || personalInfoParsed?.voicePreference;
        } catch (e) {
          console.warn('Failed to parse personalInfo for voiceId:', e);
        }
      }

      const updateResult = await prisma.immigrationSimulation.update({
        where: { id: sessionId },
        data: {
          vapiSessionId: callId
        }
      });

      // Verify update succeeded
      if (updateResult.vapiSessionId !== callId) {
        throw new Error('Database update failed: callId not persisted correctly');
      }

      // FIX: Update Prisma records from placeholder to real ID (like voice simulation)
      try {
        const { prisma: prismaInstance } = require('../database/connection');

        if (previousCallId && previousCallId.startsWith('web-call-')) {
          const existingCall = await prismaInstance.vapiCall.findFirst({
            where: { callId: previousCallId }
          });
          let existingMetadata = {};
          if (existingCall?.metadata && typeof existingCall.metadata === 'object' && !Array.isArray(existingCall.metadata)) {
            existingMetadata = existingCall.metadata;
          }

          await prismaInstance.vapiCall.updateMany({
            where: { callId: previousCallId },
            data: {
              callId: callId,
              status: 'in-progress',
              metadata: {
                ...existingMetadata,
                simulationId: sessionId,
                simulationType: 'immigration',
                userId,
                voiceId: storedVoiceId,
                isPlaceholder: false
              }
            }
          });

          await prismaInstance.vapiActiveSession.updateMany({
            where: { callId: previousCallId },
            data: { callId: callId }
          });

          console.log(`✅ Updated immigration Prisma records with real callId: ${callId} (was ${previousCallId})`);
        } else if (storedVoiceId) {
          // No placeholder found - create new records (fallback)
          const vapiService = require("./vapiService").default;
          const voiceOption = vapiService.getVoiceById(storedVoiceId);
          const assistantId = voiceOption?.assistantId;

          if (assistantId) {
            await vapiService.trackWebCall({
              vapiCallId: callId,
              assistantId,
              simulationId: sessionId,
              simulationType: 'immigration',
              metadata: {
                userId,
                voiceId: storedVoiceId
              }
            });
            console.log(`✅ Created new Prisma records for immigration call: ${callId}`);
          }
        }
      } catch (trackError) {
        // Don't fail the update if tracking fails - log and continue
        console.error('⚠️ Failed to update immigration Prisma records (non-fatal):', trackError.message);
      }

      const activeSession = activeImmigrationSessions.get(sessionId);
      if (activeSession) {
        activeSession.callId = callId;
        activeImmigrationSessions.set(sessionId, activeSession);
      }

      return { sessionId, callId };
    } catch (error) {
      logger.error('Failed to update immigration callId', { sessionId, userId, error });
      throw error;
    }
  }

  /**
   * Get user's immigration simulation history
   */
  static async getUserSimulations(userId) {
    try {
      console.log('📋 getUserSimulations: Fetching immigration simulations for user:', userId);

      // OPTIMIZATION: Use scheduledDate field directly from database instead of parsing JSON
      // Fetch simulations ordered by scheduledDate (if available) or createdAt
      const simulations = await prisma.immigrationSimulation.findMany({
        where: { userId },
        orderBy: [
          { scheduledDate: 'desc' }, // Use database field directly
          { createdAt: 'desc' }
        ]
      });

      // OPTIMIZATION: Only parse personalInfo when needed, use scheduledDate from database
      const simulationsWithDates = simulations.map((sim) => {
        let personalInfoParsed = {};

        // Use scheduledDate from database field (faster than parsing JSON)
        const scheduledDate = sim.scheduledDate ? new Date(sim.scheduledDate) : null;

        // Only parse personalInfo if we need other fields from it
        try {
          personalInfoParsed = typeof sim.personalInfo === 'string'
            ? JSON.parse(sim.personalInfo)
            : (sim.personalInfo || {});
        } catch (e) {
          console.warn('Failed to parse personalInfo for simulation:', sim.id, e);
        }

        return {
          ...sim,
          scheduledDate, // Use database field directly
          personalInfoParsed
        };
      });

      // OPTIMIZATION: Database already sorted, but ensure consistent ordering
      // (Database orderBy handles nulls, but we ensure consistency here)
      simulationsWithDates.sort((a, b) => {
        if (a.scheduledDate && b.scheduledDate) {
          return b.scheduledDate.getTime() - a.scheduledDate.getTime();
        }
        if (a.scheduledDate) return -1;
        if (b.scheduledDate) return 1;
        return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      });

      console.log('📋 getUserSimulations: Found immigration simulations:', {
        count: simulationsWithDates.length,
        simulations: simulationsWithDates.map((s) => ({
          id: s.id,
          country: s.country,
          immigrationType: s.immigrationType,
          status: s.status,
          scheduledDate: s.scheduledDate,
          createdAt: s.createdAt,
          completedAt: s.completedAt,
          finalScore: s.finalScore
        }))
      });

      // Transform simulations to match frontend expectations with dynamic status correction
      const now = new Date();
      return simulationsWithDates.map((sim) => {
        // Dynamic status correction: SCHEDULED + past scheduledDate → EXPIRED
        // EXPIRED + future scheduledDate → SCHEDULED
        let displayStatus = sim.status;
        const scheduledDate = sim.scheduledDate ? new Date(sim.scheduledDate) : null;
        const personalInfoMeta = sim.personalInfoParsed || {};
        const questionsData = personalInfoMeta.questionsData || null;
        const normalizedImmigrationType = sim.immigrationType || questionsData?.topic || null;
        const resolvedVoicePreference =
          sim.voicePreference ||
          personalInfoMeta.voicePreference ||
          questionsData?.voiceId ||
          null;

        if (scheduledDate) {
          if (sim.status === 'SCHEDULED' && scheduledDate < now) {
            displayStatus = 'EXPIRED';
          } else if (sim.status === 'EXPIRED' && scheduledDate >= now) {
            displayStatus = 'SCHEDULED';
          }
        }

        // Map immigrationType to display name
        const immigrationTypeMap = {
          'skilled_worker': 'Travailleur qualifié',
          'student': 'Étudiant',
          'family_reunification': 'Réunification familiale',
          'work_permit': 'Permis de travail',
          'work': 'Travail',
          'family': 'Regroupement familial'
        };
        const displayImmigrationType =
          immigrationTypeMap[normalizedImmigrationType] ||
          normalizedImmigrationType ||
          null;

        return {
          id: sim.id,
          country: sim.country,
          immigrationType: normalizedImmigrationType, // Use normalized value for filtering/search
          category: normalizedImmigrationType, // Keep for backward compatibility
          displayImmigrationType: displayImmigrationType, // French display name
          status: displayStatus,
          originalStatus: sim.status, // Keep original for reference
          score: sim.finalScore,
          duration: sim.duration || 300, // Default 5 minutes in seconds
          createdAt: sim.createdAt,
          scheduledDate: sim.scheduledDate ? sim.scheduledDate.toISOString() : null,
          completedAt: sim.completedAt,
          voicePreference: resolvedVoicePreference,
          questionsData,
          personalInfo: personalInfoMeta
        };
      });
    } catch (error) {
      logger.error('Failed to get user immigration simulations', { userId, error });
      throw error;
    }
  }

  /**
   * Get immigration session details
   */
  static async getSession(sessionId, userId) {
    try {
      const session = await prisma.immigrationSimulation.findFirst({
        where: { id: sessionId, userId }
      });

      if (!session) {
        throw new NotFoundError('Immigration session not found');
      }

      // Extract metadata from personalInfo JSON (for backward compatibility and additional data)
      // Note: scheduledDate and voicePreference are now in dedicated fields, but we still extract from personalInfo as fallback
      let personalInfoParsed = {};
      let bookingType = null;
      let questionsData = null;

      try {
        personalInfoParsed = typeof session.personalInfo === 'string'
          ? JSON.parse(session.personalInfo)
          : (session.personalInfo || {});

        bookingType = personalInfoParsed.bookingType || null;
        questionsData = personalInfoParsed.questionsData || null;
      } catch (e) {
        console.warn('Failed to parse personalInfo for getSession:', e);
      }

      // Use dedicated fields first, fallback to personalInfo for backward compatibility
      const scheduledDate = session.scheduledDate ? new Date(session.scheduledDate) :
        (personalInfoParsed.scheduledDate ? new Date(personalInfoParsed.scheduledDate) : null);
      const voicePreference = session.voicePreference || personalInfoParsed.voicePreference || null;

      // Return session with all fields (dedicated fields + extracted metadata)
      return {
        ...session,
        scheduledDate,
        voicePreference,
        bookingType,
        questionsData,
        personalInfoParsed
      };
    } catch (error) {
      logger.error('Failed to get immigration session', { sessionId, userId, error });
      throw error;
    }
  }

  /**
   * Helper methods
   */
  static calculateFinalResults(questions, responses) {
    let totalScore = 0;
    let maxScore = 0;
    const categoryResults = {};

    questions.forEach(question => {
      maxScore += question.points;

      if (!categoryResults[question.category]) {
        categoryResults[question.category] = {
          score: 0,
          maxScore: 0,
          questions: 0
        };
      }

      categoryResults[question.category].maxScore += question.points;
      categoryResults[question.category].questions += 1;

      const response = responses[question.id];
      if (response && response.analysis) {
        const score = (response.analysis.score / 100) * question.points;
        totalScore += score;
        categoryResults[question.category].score += score;
      }
    });

    const percentage = Math.round((totalScore / maxScore) * 100);

    return {
      totalScore: Math.round(totalScore),
      maxScore,
      percentage,
      categoryResults,
      recommendation: this.getRecommendation(percentage)
    };
  }

  static getRecommendation(percentage) {
    if (percentage >= 85) return 'EXCELLENT';
    if (percentage >= 70) return 'GOOD';
    if (percentage >= 55) return 'SATISFACTORY';
    return 'NEEDS_IMPROVEMENT';
  }

  static async generateImmigrationReport(session, results) {
    // Generate a detailed immigration report with VAPI analysis if available
    const vapiAnalysis = results.vapiAnalysis || {};
    const hasVapiData = vapiAnalysis.transcript && vapiAnalysis.transcript.length > 0;

    // Use VAPI strengths/weaknesses if available, otherwise use defaults
    const strengths = vapiAnalysis.strengths && vapiAnalysis.strengths.length > 0
      ? vapiAnalysis.strengths
      : ['Communication claire', 'Motivation évidente'];

    const weaknesses = vapiAnalysis.weaknesses && vapiAnalysis.weaknesses.length > 0
      ? vapiAnalysis.weaknesses
      : ['Améliorer les détails techniques', 'Préparer plus de documents'];

    // Calculate likelihood based on overall score
    const overallScore = results.totalScore || results.percentage || 0;
    const likelihood = overallScore >= 70 ? 'HIGH' : overallScore >= 55 ? 'MEDIUM' : 'LOW';

    return {
      recommendation: results.recommendation || (overallScore >= 70
        ? 'Votre performance est excellente. Vous êtes bien préparé pour l\'entretien d\'immigration.'
        : overallScore >= 55
          ? 'Votre performance est satisfaisante. Quelques améliorations sont recommandées.'
          : 'Votre performance nécessite des améliorations. Une préparation supplémentaire est recommandée.'),
      strengths,
      improvements: weaknesses,
      nextSteps: [
        'Préparer les documents requis',
        'Améliorer le niveau de français',
        ...(vapiAnalysis.comprehensiveFeedback ? ['Consulter les recommandations détaillées'] : [])
      ],
      likelihood,
      vapiTranscript: hasVapiData ? vapiAnalysis.transcript : null,
      comprehensiveFeedback: vapiAnalysis.comprehensiveFeedback || null
    };
  }

  static generateWelcomeMessage(country, immigrationType, level) {
    const messages = {
      'canada': {
        'skilled_worker': 'Bonjour et bienvenue à cet entretien pour le Programme des travailleurs qualifiés du Québec. Je vais vous poser quelques questions sur votre profil et vos motivations.',
        'student': 'Bonjour, nous allons procéder à l\'entretien pour votre demande de permis d\'études au Canada.',
        'family_reunification': 'Bonjour, cet entretien concerne votre demande de parrainage familial.'
      },
      'france': {
        'work_permit': 'Bonjour, nous allons examiner votre demande d\'autorisation de travail en France.',
        'student': 'Bonjour, cet entretien concerne votre demande de visa étudiant pour la France.',
        'family': 'Bonjour, nous allons discuter de votre demande de regroupement familial.'
      }
    };

    return messages[country]?.[immigrationType] || 'Bonjour et bienvenue à cet entretien d\'immigration.';
  }

  static getDefaultQuestions(country, immigrationType) {
    return [
      {
        id: 'default_q1',
        category: 'personal_info',
        question: 'Bonjour, pouvez-vous vous présenter et me dire votre nom complet?',
        expectedElements: ['nom', 'prénom', 'politesse'],
        difficulty: 'easy',
        points: 5
      },
      {
        id: 'default_q2',
        category: 'motivation',
        question: `Pourquoi souhaitez-vous immigrer au ${country}?`,
        expectedElements: ['motivation', 'projets', 'connaissance du pays'],
        difficulty: 'medium',
        points: 10
      }
    ];
  }

  /**
   * FALLBACK ONLY: Default analysis when AI completely fails
   * This should rarely be used - AI should always evaluate
   * TODO: Consider throwing an error instead of returning mock data
   */
  static getDefaultAnalysis() {
    logger.warn('⚠️ WARNING: Using fallback analysis - AI evaluation failed');
    return {
      score: 0, // Set to 0 to indicate AI failure
      maxScore: 100,
      criteria: {
        relevance: { score: 0, comment: '⚠️ Évaluation AI non disponible - veuillez réessayer' },
        completeness: { score: 0, comment: '⚠️ Évaluation AI non disponible - veuillez réessayer' },
        clarity: { score: 0, comment: '⚠️ Évaluation AI non disponible - veuillez réessayer' },
        language: { score: 0, comment: '⚠️ Évaluation AI non disponible - veuillez réessayer' },
        credibility: { score: 0, comment: '⚠️ Évaluation AI non disponible - veuillez réessayer' }
      },
      strengths: [],
      improvements: ['⚠️ L\'évaluation AI n\'a pas pu être effectuée. Veuillez réessayer.'],
      followUpNeeded: false,
      aiFailed: true // Flag to indicate this is fallback data
    };
  }

  /**
   * Get monthly immigration simulation count for user
   */
  static async getMonthlySimulationCount(userId) {
    try {
      const currentMonth = new Date();
      currentMonth.setDate(1);
      currentMonth.setHours(0, 0, 0, 0);

      // Count COMPLETED simulations for the current month
      // Removed aiFeedbacks check as it may not always be populated
      return await prisma.immigrationSimulation.count({
        where: {
          userId,
          status: 'COMPLETED',
          createdAt: {
            gte: currentMonth
          }
        }
      });
    } catch (error) {
      console.error('Error getting monthly simulation count:', error);
      throw error;
    }
  }


  /**
   * Cancel an immigration simulation
   */
  static async cancelSimulation(simulationId, userId, language = 'fr') {
    try {
      console.log('🗑️ cancelImmigrationSimulation called:', {
        simulationId,
        userId,
        simulationIdType: typeof simulationId,
        userIdType: typeof userId
      });

      // Clean IDs (remove whitespace if any)
      const cleanSimulationId = simulationId?.trim();
      const cleanUserId = userId?.trim();

      // Find the simulation - try with cleaned IDs
      let simulation = await prisma.immigrationSimulation.findFirst({
        where: {
          id: cleanSimulationId,
          userId: cleanUserId
        }
      });

      // If not found, try original IDs
      if (!simulation) {
        simulation = await prisma.immigrationSimulation.findFirst({
          where: { id: simulationId, userId }
        });
      }

      if (!simulation) {
        console.error('❌ Immigration simulation not found for cancel:', {
          simulationId: cleanSimulationId,
          userId: cleanUserId,
          triedOriginal: true
        });
        throw new NotFoundError(
          language === 'fr'
            ? 'Simulation d\'immigration introuvable'
            : 'Immigration simulation not found'
        );
      }

      // Update simulation status to CANCELLED
      const cancelledSimulation = await prisma.immigrationSimulation.update({
        where: { id: simulation.id },
        data: { status: 'CANCELLED' }
      });

      // Send cancellation email
      try {
        const user = await prisma.user.findUnique({
          where: { id: userId },
          select: {
            firstName: true,
            email: true
          }
        });

        if (user) {
          const { EmailService } = await import('./EmailService');

          // Map immigration type to display name
          const typeNames = {
            'skilled_worker': 'Travailleur qualifié',
            'student': 'Étudiant international',
            'family_reunification': 'Réunification familiale',
            'work_permit': 'Permis de travail',
            'work': 'Travail',
            'family': 'Regroupement familial'
          };

          const emailData = {
            firstName: user.firstName,
            email: user.email,
            country: simulation.country || 'CANADA',
            immigrationType: typeNames[simulation.immigrationType] || simulation.immigrationType || 'Non spécifié',
            scheduledDate: simulation.scheduledDate ? new Date(simulation.scheduledDate) : null,
            simulationId: simulation.id
          };

          await EmailService.sendImmigrationSimulationCancellationEmail(emailData);
          console.log('✅ Immigration cancellation email sent successfully to:', user.email);
        } else {
          console.warn('⚠️ User not found for cancellation email:', userId);
        }
      } catch (emailError) {
        console.error('❌ Error sending cancellation email:', {
          error: emailError?.message,
          simulationId: simulation.id,
          userId
        });
        // Don't fail cancellation if email fails - just log the error
      }

      logger.info('Immigration simulation cancelled', {
        simulationId: simulation.id,
        userId
      });

      return cancelledSimulation;
    } catch (error) {
      logger.error('Failed to cancel immigration simulation', { simulationId, userId, error });
      throw error;
    }
  }

  /**
   * Reschedule an immigration simulation
   */
  static async rescheduleSimulation(simulationId, userId, newDate, voicePreference, language = 'fr') {
    try {
      console.log('📅 rescheduleImmigrationSimulation called:', {
        simulationId,
        userId,
        newDate: newDate.toISOString(),
        voicePreference
      });

      // Clean IDs
      const cleanSimulationId = simulationId?.trim();
      const cleanUserId = userId?.trim();

      // Find the simulation
      let simulation = await prisma.immigrationSimulation.findFirst({
        where: {
          id: cleanSimulationId,
          userId: cleanUserId
        }
      });

      if (!simulation) {
        simulation = await prisma.immigrationSimulation.findFirst({
          where: { id: simulationId, userId }
        });
      }

      if (!simulation) {
        console.error('❌ Immigration simulation not found for reschedule:', {
          simulationId: cleanSimulationId,
          userId: cleanUserId
        });
        throw new NotFoundError(
          language === 'fr'
            ? 'Simulation d\'immigration introuvable'
            : 'Immigration simulation not found'
        );
      }

      // Allow rescheduling for SCHEDULED, ACTIVE, and EXPIRED sessions
      // Only block COMPLETED and CANCELLED
      if (simulation.status === 'COMPLETED' || simulation.status === 'CANCELLED') {
        throw new ValidationError(
          language === 'fr'
            ? 'Cette simulation ne peut pas être reprogrammée'
            : 'This simulation cannot be rescheduled'
        );
      }

      // Update simulation - if it was EXPIRED, change status to SCHEDULED
      const updateData = {
        scheduledDate: newDate,
        updatedAt: new Date()
      };

      // If simulation was EXPIRED, change status to SCHEDULED
      if (simulation.status === 'EXPIRED') {
        updateData.status = 'SCHEDULED';
      }

      // Update simulation with new scheduledDate
      const rescheduledSimulation = await prisma.immigrationSimulation.update({
        where: { id: simulation.id },
        data: updateData
      });

      // Send rescheduling confirmation email
      try {
        const user = await prisma.user.findUnique({
          where: { id: userId },
          select: { firstName: true, lastName: true, email: true }
        });

        if (user) {
          // Use email service for rescheduling confirmation
          const { EmailService } = await import('./EmailService');

          // Generate temporary token for access link
          const { default: TemporaryTokenService } = await import('./TemporaryTokenService');
          const token = await TemporaryTokenService.generateToken(
            userId,
            rescheduledSimulation.id,
            'immigration',
            new Date(Date.now() + 24 * 60 * 60 * 1000) // 24 hours
          );

          const simulationUrl = `${process.env.FRONTEND_URL || 'http://localhost:3000'}/immigration-simulations/${rescheduledSimulation.id}?token=${token}`;

          const emailData = {
            to: user.email,
            firstName: user.firstName || '',
            lastName: user.lastName || '',
            country: rescheduledSimulation.country,
            immigrationType: rescheduledSimulation.immigrationType,
            scheduledDate: newDate,
            duration: `${Math.floor((rescheduledSimulation.duration || 300) / 60)} minutes`,
            simulationId: rescheduledSimulation.id,
            accessUrl: simulationUrl
          };

          await EmailService.sendImmigrationSimulationReschedulingEmail(emailData);
          console.log('✅ Rescheduling confirmation email sent');
        }
      } catch (emailError) {
        console.error('❌ Error sending rescheduling email:', emailError);
        // Don't fail reschedule if email fails
      }

      logger.info('Immigration simulation rescheduled', {
        simulationId: simulation.id,
        userId,
        newDate: newDate.toISOString()
      });

      return rescheduledSimulation;
    } catch (error) {
      logger.error('Failed to reschedule immigration simulation', { simulationId, userId, error });
      throw error;
    }
  }

  /**
   * Send booking confirmation email with secure access link
   */
  static async sendBookingConfirmation(session) {
    try {
      console.log('📧 Preparing to send immigration booking confirmation email...', {
        sessionId: session.id,
        userEmail: session.user?.email
      });

      // Generate temporary token for secure access
      // Token expires 2 minutes after simulation ends (when student/AI hangs up)
      const { default: TemporaryTokenService } = await import('./TemporaryTokenService');

      // Extract scheduledDate from session (stored in personalInfo JSON or passed directly)
      let scheduledDate = null;
      if (session.scheduledDate) {
        // If scheduledDate is passed directly in session object
        scheduledDate = new Date(session.scheduledDate);
      } else if (session.personalInfo) {
        // Extract from personalInfo JSON
        try {
          const personalInfoParsed = typeof session.personalInfo === 'string'
            ? JSON.parse(session.personalInfo)
            : session.personalInfo;
          if (personalInfoParsed && personalInfoParsed.scheduledDate) {
            scheduledDate = new Date(personalInfoParsed.scheduledDate);
          }
        } catch (e) {
          console.warn('Failed to parse personalInfo for scheduledDate:', e);
        }
      }

      if (!scheduledDate) {
        console.warn('⚠️ No scheduledDate found for booking confirmation email:', {
          sessionId: session.id,
          hasScheduledDate: !!session.scheduledDate,
          hasPersonalInfo: !!session.personalInfo
        });
        // For AUTO bookings, use createdAt + 5 minutes as fallback
        scheduledDate = session.createdAt ? new Date(new Date(session.createdAt).getTime() + 5 * 60 * 1000) : new Date();
      }

      // Calculate estimated simulation end time (scheduledDate + duration)
      const durationInSeconds = session.duration || 300; // 5 minutes default
      const estimatedEndTime = new Date(scheduledDate.getTime() + durationInSeconds * 1000);

      // Token should be valid until 2 minutes after simulation ends
      // We'll use a longer expiration window and validate at access time based on actual end time
      const now = new Date();
      const hoursUntilEstimatedEnd = Math.max(1, (estimatedEndTime.getTime() - now.getTime()) / (1000 * 60 * 60) + (2 / 60)); // Add 2 minutes buffer

      const temporaryToken = await TemporaryTokenService.generateToken(
        session.userId,
        session.id,
        'immigration',
        hoursUntilEstimatedEnd // Valid until estimated end + 2 minutes (actual validation happens at access time)
      );

      // Create secure access link
      const simulationUrl = `${process.env.FRONTEND_URL || 'http://localhost:3000'}/immigration-simulations/${session.id}?token=${temporaryToken}`;

      // Get voice name from questionsData or personalInfo
      let voiceDisplayName = 'Voix par défaut';
      let questionsData = null;

      if (session.questionsData) {
        questionsData = typeof session.questionsData === 'string' ? JSON.parse(session.questionsData) : session.questionsData;
      } else if (session.personalInfo) {
        try {
          const personalInfoParsed = typeof session.personalInfo === 'string'
            ? JSON.parse(session.personalInfo)
            : session.personalInfo;
          questionsData = personalInfoParsed.questionsData || {};
        } catch (e) {
          console.warn('Failed to parse personalInfo for questionsData:', e);
        }
      }

      if (questionsData) {
        const voiceId = questionsData.voiceId || session.voicePreference;
        if (voiceId) {
          const vapiService = require("./vapiService").default;
          const availableVoices = vapiService.getVoiceOptions();
          const voice = availableVoices.find(v => v.id === voiceId);
          if (voice) {
            voiceDisplayName = voice.name;
          }
        }
      } else if (session.voicePreference) {
        // Fallback to voicePreference if directly available
        const vapiService = require("./vapiService").default;
        const availableVoices = vapiService.getVoiceOptions();
        const voice = availableVoices.find(v => v.id === session.voicePreference);
        if (voice) {
          voiceDisplayName = voice.name;
        }
      }

      // Get country name
      const countryNames = {
        'CANADA': 'Canada',
        'FRANCE': 'France',
        'BELGIUM': 'Belgique'
      };
      const countryName = countryNames[session.country] || session.country;

      // Get topic name
      const topicNames = {
        'skilled_worker': 'Travailleur qualifié',
        'student': 'Étudiant international',
        'work_permit': 'Permis de travail',
        'family_reunification': 'Réunification familiale',
        'immigration': 'Immigration générale',
        'school': 'École / Études',
        'work': 'Travail / Professionnel',
        'relocation': 'Déménagement / Famille'
      };
      const topicName = topicNames[session.immigrationType] || session.immigrationType;

      const { EmailService } = require('./EmailService');
      const emailData = {
        firstName: session.user.firstName,
        email: session.user.email,
        scheduledDate: scheduledDate,
        country: countryName,
        immigrationType: topicName,
        voicePreference: voiceDisplayName,
        duration: '5 minutes',
        simulationId: session.id,
        accessUrl: simulationUrl,
        userId: session.userId
      };

      console.log('📧 Sending immigration booking confirmation email...', {
        to: emailData.email,
        simulationId: emailData.simulationId,
        hasAccessUrl: !!emailData.accessUrl
      });

      await EmailService.sendImmigrationSimulationConfirmationEmail(emailData);

      console.log('✅ Immigration booking confirmation email sent successfully');
    } catch (error) {
      console.error('❌ Error sending immigration booking confirmation email:', {
        error: error?.message,
        sessionId: session?.id,
        userEmail: session?.user?.email
      });
      throw error;
    }
  }

  /**
   * Mark all expired immigration sessions (SCHEDULED sessions where scheduledDate has passed)
   */
  static async markExpiredImmigrationSessions() {
    try {
      const now = new Date();

      // Find SCHEDULED sessions where scheduledDate has passed
      const scheduledExpiredCount = await prisma.immigrationSimulation.updateMany({
        where: {
          status: 'SCHEDULED',
          scheduledDate: {
            lt: now // scheduledDate is in the past
          }
        },
        data: {
          status: 'EXPIRED'
        }
      });

      // Also mark ACTIVE sessions that started more than 30 minutes ago and scheduledDate is past
      const activeExpiredCount = await prisma.immigrationSimulation.updateMany({
        where: {
          status: 'ACTIVE',
          scheduledDate: {
            lt: new Date(Date.now() - 30 * 60 * 1000) // 30 minutes ago
          }
        },
        data: {
          status: 'EXPIRED'
        }
      });

      logger.info('Marked expired immigration sessions', {
        scheduled: scheduledExpiredCount.count,
        active: activeExpiredCount.count
      });

      return {
        scheduled: scheduledExpiredCount.count,
        active: activeExpiredCount.count
      };
    } catch (error) {
      logger.error('Error marking expired immigration sessions', { error });
      throw error;
    }
  }

  /**
   * Delete an immigration simulation (only CANCELLED simulations can be deleted)
   */
  static async deleteImmigrationSimulation(simulationId, userId, language = 'fr') {
    try {
      const simulation = await prisma.immigrationSimulation.findFirst({
        where: { id: simulationId, userId }
      });

      if (!simulation) {
        throw new NotFoundError(
          language === 'fr'
            ? 'Simulation d\'immigration introuvable'
            : 'Immigration simulation not found'
        );
      }

      if (simulation.status !== 'CANCELLED') {
        throw new ValidationError(
          language === 'fr'
            ? 'Seules les simulations annulées peuvent être supprimées'
            : 'Only cancelled simulations can be deleted'
        );
      }

      await prisma.immigrationSimulation.delete({
        where: { id: simulationId }
      });

      logger.info('Immigration simulation deleted', { simulationId, userId });
      return { success: true };
    } catch (error) {
      logger.error('Failed to delete immigration simulation', { simulationId, userId, error });
      throw error;
    }
  }
}

module.exports = ImmigrationSimulationService;
