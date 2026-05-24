import { prisma } from '@infrastructure/prisma/connection';
import { logger } from '@shared/utils/logger';
import { ValidationError, NotFoundError } from '@shared/utils/errors';
import { ImmigrationScenarioService } from './ImmigrationScenarioService';
import { ImmigrationSessionManager } from './ImmigrationSessionManager';
import { ImmigrationAI } from './ImmigrationAI';
import { ImmigrationEmail } from './ImmigrationEmail';
import { UsageTracker } from '../../subscriptions/UsageTracker';
import { VapiPromptBuilder } from '../../../../infrastructure/vapi/VapiPromptBuilder';
// vapiService is required dynamically to avoid circular dependency issues
const getVapiService = () => require('../../VapiService').default;

export class ImmigrationInterviewFlow {
    public static async createSession(userId: string, data: any) {
        const { country, immigrationType, level, personalInfo, voicePreference, bookingType, scheduledDate } = data;

        // Limit check (Simplified for brevity, would use simulationLimitService)
        const scenarios = ImmigrationScenarioService.getAvailableScenarios();
        if (!scenarios[country as keyof typeof scenarios] || !scenarios[country as keyof typeof scenarios].types[immigrationType as any]) {
            throw new ValidationError('Invalid country or immigration type');
        }

        const questions = await ImmigrationScenarioService.generateInterviewQuestions(country, immigrationType, level, personalInfo);
        const scheduledDateTime = bookingType === 'MANUAL' && scheduledDate ? new Date(scheduledDate) : new Date();
        const voiceId = voicePreference || 'france_female_1';

        const personalInfoWithMetadata = {
            ...(personalInfo || {}),
            scheduledDate: scheduledDateTime.toISOString(),
            voicePreference: voiceId,
            bookingType: bookingType || 'AUTO',
            questionsData: { voiceId, country: country.toUpperCase(), topic: immigrationType, bookingType }
        };

        const session = await prisma.immigrationSimulation.create({
            data: {
                userId, country: country.toUpperCase(), immigrationType, level: level || 'B1',
                status: 'SCHEDULED', voicePreference: voiceId,
                personalInfo: JSON.stringify(personalInfoWithMetadata),
                questions: JSON.stringify(questions), responses: JSON.stringify({}),
                currentQuestionIndex: 0, duration: 600, // 10 minutes
                // Fields added in schema migration:
                scheduledDate: scheduledDateTime,
                agentDifficulty: data.agentDifficulty || 'standard',
                immigrationSubType: data.immigrationSubType || null,
            } as any
        });

        ImmigrationEmail.sendBookingConfirmation(session).catch(e => logger.warn('Email failed', e));

        return {
            id: session.id, country, immigrationType, status: 'SCHEDULED',
            duration: 600, totalQuestions: questions.length, // 10 minutes
            welcomeMessage: ImmigrationScenarioService.generateWelcomeMessage(country, immigrationType, level),
            scheduledDate: scheduledDateTime
        };
    }

    public static async startSession(sessionId: string, userId: string) {
        const existing = await prisma.immigrationSimulation.findFirst({ where: { id: sessionId, userId } });
        if (!existing) throw new NotFoundError('Session not found');

        if (existing.status === 'ACTIVE') {
            const { session } = await ImmigrationSessionManager.loadSessionState(sessionId);
            // Try to get assistantId from existing session or recreate
            const existingAssistantId = (session as any)?.assistantId || '';
            return {
                id: existing.id,
                status: 'ACTIVE',
                resumed: true,
                currentQuestionIndex: session?.questionCount || 0,
                assistant: existingAssistantId ? { id: existingAssistantId } : null
            };
        }

        // Get voice preference from simulation (stored in personalInfo or voicePreference field)
        let voiceId: string | null = null;
        try {
            const personalInfo = typeof existing.personalInfo === 'string'
                ? JSON.parse(existing.personalInfo)
                : existing.personalInfo;
            voiceId = personalInfo?.voiceId || personalInfo?.voicePreference || existing.voicePreference;
        } catch { /* ignore */ }

        // Get VAPI service
        const vapiService = getVapiService();

        // Resolve voice ID
        if (!voiceId) {
            const matching = vapiService.getVoiceOptions().filter((v: any) =>
                existing.voicePreference ? v.gender === existing.voicePreference : true
            );
            const pool = matching.length ? matching : vapiService.getVoiceOptions();
            voiceId = pool[0]?.id;
        }

        const selectedVoice = vapiService.getVoiceById(voiceId) || vapiService.getVoiceOptions()[0];
        if (!selectedVoice) throw new Error('No voice options configured for immigration simulation');

        // Parse questions from simulation
        let questions: any[] = [];
        try {
            questions = JSON.parse(existing.questions || '[]');
        } catch { /* ignore */ }

        // Get immigration-specific config (used in assistantOverrides, not new assistant)
        const { systemPrompt, tools } = VapiPromptBuilder.getImmigrationAssistantConfig(
            existing.country,
            existing.immigrationType,
            questions
        );

        // Use cached voice assistant ID (same approach as VoiceSimulationFlow)
        // The immigration-specific behavior is applied via assistantOverrides at call-start time
        const assistantId = selectedVoice.assistantId;
        if (!assistantId) throw new Error(`No assistantId configured for voice: ${selectedVoice.id}`);

        // Create call overrides (matching voice simulation pattern)
        // Tools enable AI to track questions, analyze responses, and reason
        const assistantOverrides = {
            model: {
                provider: 'openai',
                model: 'gpt-4o',
                messages: [{ role: 'system', content: systemPrompt }],
                tools,
                temperature: 0.7,
                maxTokens: 150
            },
            voice: selectedVoice.voiceSettings,
            firstMessageMode: 'assistant-speaks-first-with-model-generated-message',
            silenceTimeoutSeconds: 600,
            maxDurationSeconds: 600,
            transcriber: { provider: 'deepgram', model: 'nova-2', language: 'fr', smartFormat: true, endpointing: 300 }
        };

        const preferences = ImmigrationSessionManager.extractSessionPreferences(existing);
        const session = {
            simulationId: sessionId, userId, assistantId, callId: '',
            country: existing.country, immigrationType: existing.immigrationType,
            topic: preferences.normalizedTopic || existing.immigrationType,
            askedQuestions: new Map(), questionResponses: new Map(),
            currentLevel: existing.level || 'B1', questionCount: 0,
            performanceScores: { relevance: [], completeness: [], clarity: [], language: [], credibility: [] },
            preferences, startTime: new Date(), needsTopicDiscovery: !preferences.normalizedTopic,
            topicDiscoveryCompleted: !!preferences.normalizedTopic, topicCaptureAsked: false
        };

        ImmigrationSessionManager.setSession(sessionId, session as any);
        await prisma.immigrationSimulation.update({
            where: { id: sessionId },
            data: {
                status: 'IN_PROGRESS',
                startedAt: new Date(),
                voicePreference: selectedVoice.id
            }
        });

        return {
            id: sessionId,
            status: 'IN_PROGRESS',
            welcomeMessage: ImmigrationScenarioService.generateWelcomeMessage(existing.country, existing.immigrationType, existing.level),
            assistant: { id: assistantId },
            assistantOverrides,
            voiceId: selectedVoice.id,
            voiceName: selectedVoice.name
        };
    }

    public static async processResponse(sessionId: string, userId: string, data: any) {
        const { questionId, response, timeSpent } = data;
        const sessionDoc = await prisma.immigrationSimulation.findFirst({ where: { id: sessionId, userId } });
        if (!sessionDoc) throw new NotFoundError('Session not found');

        const questions = JSON.parse(sessionDoc.questions);
        const responses = JSON.parse(sessionDoc.responses);
        const currentQ = questions.find((q: any) => q.id === questionId);
        if (!currentQ) throw new NotFoundError('Question not found');

        const analysis = await ImmigrationAI.analyzeResponse(currentQ, response, sessionDoc.level);
        responses[questionId] = { response, timeSpent, submittedAt: new Date(), analysis };

        const next = await ImmigrationAI.determineNextAction(currentQ, response, analysis, questions, sessionDoc.currentQuestionIndex);
        await prisma.immigrationSimulation.update({
            where: { id: sessionId },
            data: { responses: JSON.stringify(responses), currentQuestionIndex: next.nextIndex }
        });

        return { analysis, feedback: next.feedback, nextQuestion: next.nextQuestion, isFollowUp: next.isFollowUp };
    }

    public static async completeSession(sessionId: string, userId: string, callIdOverride?: string, transcript?: string) {
        const session = await prisma.immigrationSimulation.findUnique({ where: { id: sessionId, userId } });
        if (!session) throw new NotFoundError('Session not found');

        const callId = callIdOverride || (session as any).vapiSessionId;
        if (callId && !callId.startsWith('web-call-') && !callId.startsWith('pending_')) {
            try { await getVapiService().endCall(callId); } catch (e) { }
        }

        // Validate student participation from transcript
        const hasStudentSpoken = transcript && transcript.includes('Étudiant:');
        const studentLines = hasStudentSpoken ? transcript.split('Étudiant:').length - 1 : 0;
        const minimumRequiredLines = 3; // Student must speak at least 3 times

        // For VAPI-based immigration simulations, calculate score based on participation
        let results = { totalScore: 0, maxScore: 100, percentage: 0, categoryResults: {}, recommendation: 'NEEDS_IMPROVEMENT' };
        
        // Check if there are any traditional questions/responses (fallback)
        const questions = JSON.parse(session.questions || '[]');
        const responses = JSON.parse(session.responses || '{}');
        
        if (questions.length > 0 && Object.keys(responses).length > 0) {
            // Use traditional scoring if data exists
            results = ImmigrationAI.calculateFinalResults(questions, responses);
        } else if (hasStudentSpoken && studentLines >= minimumRequiredLines) {
            // For VAPI calls with valid participation, calculate score based on session completion
            const sessionData = ImmigrationSessionManager.getSession(sessionId);
            const participatedTime = sessionData ? Math.floor((Date.now() - sessionData.startTime.getTime()) / 1000) : 0;
            const expectedDuration = session.duration || 600; // 10 minutes default
            
            // Base score on participation time (70% for full participation)
            const participationScore = Math.min(70, Math.round((participatedTime / expectedDuration) * 70));
            
            // Add 30% for completing the session
            const completionScore = 30;
            
            results.totalScore = participationScore + completionScore;
            results.percentage = results.totalScore;
            results.maxScore = 100;
            results.categoryResults = {
                participation: { score: participationScore, maxScore: 70, questions: 1 },
                completion: { score: completionScore, maxScore: 30, questions: 1 }
            };
            results.recommendation = ImmigrationAI.getRecommendation(results.percentage);
        } else {
            // Student didn't speak enough - return 0 score
            results = {
                totalScore: 0,
                maxScore: 100,
                percentage: 0,
                categoryResults: {
                    participation: { score: 0, maxScore: 100, questions: 0 }
                },
                recommendation: 'NEEDS_IMPROVEMENT'
            };
        }
        
        // Don't grade or complete if student didn't participate
        if (!hasStudentSpoken || studentLines < minimumRequiredLines) {
            await prisma.immigrationSimulation.update({
                where: { id: sessionId },
                data: { status: 'CANCELLED', finalScore: 0, finalReport: JSON.stringify({
                    error: 'Simulation annulée : le candidat n\'a pas participé à l\'entretien',
                    recommendation: 'NEEDS_IMPROVEMENT',
                    participation: 'Aucune participation détectée'
                })}
            });
            return {
                status: 'CANCELLED',
                message: 'Simulation annulée : participation insuffisante',
                totalScore: 0,
                percentage: 0,
                report: { error: 'Aucune participation détectée' }
            };
        }

        const report = await ImmigrationAI.generateImmigrationReport(session, results);

        // Update simulation with finalReport (contains category-level data)
        await prisma.immigrationSimulation.update({
            where: { id: sessionId },
            data: { 
                status: 'COMPLETED', 
                finalScore: results.totalScore, 
                finalReport: JSON.stringify(report)
            }
        });

        // Increment quota when simulation is completed
        await UsageTracker.incrementQuota(userId, 'IMMIGRATION');

        try {
            const { XPService } = require('../../XpService');
            const AchievementTriggerService = require('../../AchievementTriggerService').AchievementTriggerService;
            const { StudyTrackingService } = require('../../StudyTrackingService');
            await XPService.awardSimulationXP(userId, sessionId, results.percentage);
            await AchievementTriggerService.checkSimulationAchievements(userId, 'IMMIGRATION', results.percentage);
            await StudyTrackingService.recordDailyActivity(userId, 30, new Date());
        } catch (xpError: any) {
            console.error('Failed to award XP for immigration simulation', { userId, sessionId, error: xpError.message });
        }

        ImmigrationSessionManager.deleteSession(sessionId);
        return { status: 'COMPLETED', ...results, report };
    }

    public static async updateCallId(sessionId: string, userId: string | null, callId: string) {
        // vapiSessionId is now in the Prisma schema after migration — cast until migrate is run
        await prisma.immigrationSimulation.update({ where: { id: sessionId }, data: { vapiSessionId: callId } as any });
        const session = ImmigrationSessionManager.getSession(sessionId);
        if (session) session.callId = callId;
        return { sessionId, callId };
    }
}
