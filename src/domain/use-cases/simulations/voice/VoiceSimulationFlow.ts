import { prisma } from '@infrastructure/prisma/connection';
import vapiService from '../../VapiService';
import { VoiceSessionManager, SimulationSession } from './VoiceSessionManager';
import { VoiceSimulationEmail } from './VoiceSimulationEmail';
import { UsageTracker } from '../../subscriptions/UsageTracker';

export class VoiceSimulationFlow {
    public static async updateCallId(simulationId: string, userId: string | null, callId: string, allowWithoutUser = false) {
        try {
            if (callId.startsWith('web-call-')) throw new Error('Invalid callId format: placeholder ID');
            const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(callId);
            if (!isUUID && !callId.startsWith('call_')) throw new Error('Invalid callId format');

            const simulation = await prisma.voiceSimulation.findFirst({ where: { id: simulationId, ...(userId ? { userId } : {}) } });
            if (!simulation || (!userId && !allowWithoutUser)) throw new Error('Simulation not found');

            const previousCallId = simulation.vapiSessionId;
            const questionsData = (simulation.questionsData as any) || {};
            const updateResult = await prisma.voiceSimulation.update({ where: { id: simulationId }, data: { vapiSessionId: callId } });

            try {
                const assistantId = this.resolveAssistantId(questionsData.voiceId, simulation.voicePreference);
                if (previousCallId?.startsWith('web-call-')) {
                    const existingCall = await prisma.vapiCall.findFirst({ where: { callId: previousCallId } });
                    const existingMetadata = (existingCall?.metadata && typeof existingCall.metadata === 'object') ? existingCall.metadata as any : {};

                    await prisma.vapiCall.updateMany({
                        where: { callId: previousCallId },
                        data: { callId, status: 'in-progress', metadata: { ...existingMetadata, simulationId, simulationType: 'voice', userId, voiceId: questionsData.voiceId, isPlaceholder: false } }
                    });
                    await prisma.vapiActiveSession.updateMany({ where: { callId: previousCallId }, data: { callId } });
                } else if (assistantId) {
                    await vapiService.trackWebCall({ vapiCallId: callId, assistantId, simulationId, simulationType: 'voice', metadata: { userId, voiceId: questionsData.voiceId } });
                }
            } catch (trackError: any) {
                console.error('⚠️ Tracking update failed:', trackError.message);
            }

            const session = VoiceSessionManager.getSession(simulationId);
            if (session) {
                session.callId = callId;
                VoiceSessionManager.setSession(simulationId, session);
            }
            return { simulationId, callId };
        } catch (error) {
            console.error('❌ Error updating VAPI callId:', error);
            throw error;
        }
    }

    private static resolveAssistantId(storedVoiceId: string, voicePreference: string): string | undefined {
        if (storedVoiceId) {
            const voiceOption = vapiService.getVoiceById(storedVoiceId);
            if (voiceOption?.assistantId) return voiceOption.assistantId;
        }
        const fallbackVoice = vapiService.getVoiceOptions().find(o => o.id === storedVoiceId || o.gender === voicePreference);
        return fallbackVoice?.assistantId;
    }

    public static async startSimulation(simulationId: string): Promise<any> {
        try {
            const result = await prisma.$transaction(async (tx) => {
                const sim = await tx.voiceSimulation.findUnique({ where: { id: simulationId } });
                if (!sim) throw new Error('Simulation not found');

                const isPlaceholder = sim.vapiSessionId?.startsWith('web-call-');
                if (sim.status === 'SCHEDULED') {
                    const updated = await tx.voiceSimulation.update({ where: { id: simulationId, status: 'SCHEDULED' }, data: { status: 'ACTIVE' } });
                    return { simulation: updated, resume: false, previousCallId: isPlaceholder ? sim.vapiSessionId : null };
                }
                if (sim.status === 'ACTIVE') {
                    // Allow restart regardless of whether a previous callId exists:
                    // - No callId or placeholder: normal resume path
                    // - Real callId: previous call was dropped/abandoned, clean it up and start fresh
                    const previousCallId = sim.vapiSessionId || null;
                    return { simulation: sim, resume: true, previousCallId };
                }
                throw new Error(`Invalid status: ${sim.status}`);
            }, { timeout: 10000, isolationLevel: 'Serializable' });

            if (result.resume && result.previousCallId) {
                await prisma.vapiCall.deleteMany({ where: { callId: result.previousCallId } });
                await prisma.vapiActiveSession.deleteMany({ where: { callId: result.previousCallId } });
                VoiceSessionManager.deleteSession(simulationId);
            }

            const progressiveQuestions = await vapiService.getProgressiveQuestions();
            let voiceId = (result.simulation.questionsData as any)?.voiceId;
            if (!voiceId) {
                const matching = vapiService.getVoiceOptions().filter(v => v.gender === result.simulation.voicePreference);
                const pool = (matching.length ? matching : vapiService.getVoiceOptions());
                if (!pool.length) throw new Error('No voice options configured');
                voiceId = pool[Math.floor(Math.random() * pool.length)]?.id;
            }

            let selectedVoice = vapiService.getVoiceById(voiceId) || vapiService.getVoiceOptions()[0];
            const assistantId = selectedVoice.assistantId;
            if (!assistantId) throw new Error(`No assistantId for voice: ${voiceId}`);

            const { systemPrompt, tools } = vapiService.getVoiceSimulationConfig(progressiveQuestions);
            // Override assistant-level defaults at call-start time. The frontend passes these to
            // vapi.start() so VAPI applies them to this specific call.
            // - silenceTimeoutSeconds: set to max so the call NEVER ends on student silence
            //   (the AI is instructed in the prompt to re-engage gently if the student is quiet)
            // - maxDurationSeconds: 600s = 10 minutes, matching the UI timer
            const overrides = {
                model: {
                    provider: 'openai',
                    model: 'gpt-4o',
                    messages: [{ role: 'system', content: systemPrompt }],
                    tools,
                    temperature: 0.7,
                    maxTokens: 150
                },
                firstMessageMode: 'assistant-speaks-first-with-model-generated-message',
                silenceTimeoutSeconds: 600,
                maxDurationSeconds: 600,
                transcriber: { provider: 'deepgram', model: 'nova-2', language: 'fr', smartFormat: true, endpointing: 300 }
            } as any;

            const call = await vapiService.startWebCall(simulationId, assistantId, 'voice', 'fr', overrides);

            const session: SimulationSession = {
                simulationId, userId: result.simulation.userId, assistantId, callId: call.id, voiceId,
                askedQuestions: new Map(), questionResponses: new Map(), currentLevel: 'A1', questionCount: 0,
                performanceScores: { fluency: [], grammar: [], vocabulary: [], pronunciation: [], coherence: [] },
                startTime: new Date()
            };

            VoiceSessionManager.setSession(simulationId, session);
            VoiceSessionManager.persistSessionsToDisk();

            // Ensure duration is at least 600s (10 minutes) - guards against legacy data
            const safeDuration = Math.max(result.simulation.duration || 600, 600);
            await prisma.voiceSimulation.update({
                where: { id: simulationId },
                data: {
                    questionsData: { voiceId, voiceName: selectedVoice.name, ...progressiveQuestions },
                    duration: safeDuration
                }
            });

            // CRITICAL: return assistantOverrides so the frontend passes them to vapi.start().
            // Without this, VAPI uses the assistant-level defaults (silenceTimeoutSeconds=30s)
            // which causes calls to end after ~30 seconds of student silence.
            return {
                simulation: { ...result.simulation, duration: safeDuration },
                call,
                assistant: { id: assistantId },
                assistantOverrides: overrides
            };
        } catch (error) {
            console.error('Error starting simulation:', error);
            throw error;
        }
    }

    public static async endSimulation(simulationId: string, callIdOverride?: string, clientTranscript?: string): Promise<any> {
        try {
            const sim = await prisma.voiceSimulation.findUnique({ where: { id: simulationId }, select: { vapiSessionId: true, userId: true } });
            if (!sim) throw new Error('Simulation not found');

            const session = VoiceSessionManager.getSession(simulationId);
            const callId = callIdOverride || session?.callId || sim.vapiSessionId;

            // VALIDATION: Check if student participated (minimum 3 responses)
            const minimumRequiredLines = 3;
            const hasStudentSpoken = clientTranscript && clientTranscript.includes('Étudiant');
            const studentLines = hasStudentSpoken 
                ? (clientTranscript.match(/Étudiant:/g) || []).length 
                : 0;
            
            const isValidParticipation = studentLines >= minimumRequiredLines;

            console.log('Voice simulation validation:', {
                simulationId,
                hasStudentSpoken,
                studentLines,
                minimumRequiredLines,
                isValidParticipation
            });

            if (!isValidParticipation) {
                console.log('Voice simulation cancelled: insufficient student participation');
                
                // Mark as CANCELLED with 0 score
                await prisma.voiceSimulation.update({
                    where: { id: simulationId },
                    data: {
                        status: 'CANCELLED',
                        overallScore: 0,
                        aiEvaluationStatus: 'FAILED',
                        feedback: 'Simulation annulée: participation insuffisante de l\'étudiant (moins de 3 réponses)'
                    }
                });

                VoiceSessionManager.deleteSession(simulationId);

                // NO quota increment, NO XP awarded
                return { 
                    results: { overallScore: 0, cancelled: true, reason: 'insufficient_participation' },
                    message: 'Voice simulation cancelled due to insufficient student participation'
                };
            }

            if (!callId) {
                const results = await this.generateFallbackResults(simulationId, session);
                await VoiceSimulationEmail.sendResultsEmail(results);
                VoiceSessionManager.deleteSession(simulationId);

                try {
                    const { XPService } = require('../../XpService');
                    const AchievementTriggerService = require('../../AchievementTriggerService').AchievementTriggerService;
                    const simRecord = await prisma.voiceSimulation.findUnique({ where: { id: simulationId }, select: { userId: true, overallScore: true } });
                    if (simRecord?.userId) {
                        const score = simRecord.overallScore ?? (results?.resultsData?.overallScore ?? 0);
                        await XPService.awardSimulationXP(simRecord.userId, simulationId, score);
                        await AchievementTriggerService.checkSimulationAchievements(simRecord.userId, 'VOICE', score);
                    }
                } catch (xpError: any) {
                    console.error('Failed to award XP for voice simulation (no-callId path)', { simulationId, error: xpError.message });
                }

                return { results, message: 'Completed with fallback (no callId)' };
            }

            if (callIdOverride && sim.vapiSessionId !== callIdOverride) {
                await prisma.voiceSimulation.update({ where: { id: simulationId }, data: { vapiSessionId: callIdOverride } });
            }

            if (!callId.startsWith('web-call-')) {
                try { await vapiService.endCall(callId); } catch (e) { console.warn('End call failed:', callId); }
            }

            let results;
            if (clientTranscript) {
                results = await vapiService.processCallResults(callId, simulationId, { transcript: clientTranscript, id: callId, status: 'ended' });
            } else if (!callId.startsWith('web-call-')) {
                try { results = await vapiService.processCallResults(callId, simulationId); }
                catch (e) { results = await this.generateFallbackResults(simulationId, session); }
            } else {
                results = await this.generateFallbackResults(simulationId, session);
            }

            VoiceSessionManager.deleteSession(simulationId);
            await VoiceSimulationEmail.sendResultsEmail(results);

            try {
                const { XPService } = require('../../XpService');
                const AchievementTriggerService = require('../../AchievementTriggerService').AchievementTriggerService;
                const simRecord = await prisma.voiceSimulation.findUnique({ where: { id: simulationId }, select: { userId: true, overallScore: true } });
                if (simRecord?.userId) {
                    const score = simRecord.overallScore ?? (results?.resultsData?.overallScore ?? 0);
                    await XPService.awardSimulationXP(simRecord.userId, simulationId, score);
                    await AchievementTriggerService.checkSimulationAchievements(simRecord.userId, 'VOICE', score);
                }
            } catch (xpError: any) {
                console.error('Failed to award XP for voice simulation (fallback)', { simulationId, error: xpError.message });
            }

            return { results, message: 'Voice simulation completed' };
        } catch (error) {
            console.error('[VoiceSimulation] Global End Error:', error);
            throw error;
        }
    }

    public static async generateFallbackResults(simulationId: string, session?: SimulationSession | null): Promise<any> {
        if (!session) {
            const sim = await prisma.voiceSimulation.findUnique({ where: { id: simulationId }, select: { vapiSessionId: true } });
            if (sim?.vapiSessionId && !sim.vapiSessionId.startsWith('web-call-')) {
                const prismaSession = await prisma.vapiActiveSession.findFirst({ where: { callId: sim.vapiSessionId } });
                if (prismaSession) session = VoiceSessionManager.buildSessionFromPrisma(simulationId, prismaSession);
            }
        }

        if (!session) {
            const sim = await prisma.voiceSimulation.update({ where: { id: simulationId }, data: { status: 'COMPLETED', aiEvaluationStatus: 'FAILED' } });
            // Increment quota when simulation is completed
            if (sim.userId) {
                await UsageTracker.incrementQuota(sim.userId, 'VOICE');
                try {
                    const { StudyTrackingService } = require('../../StudyTrackingService');
                    await StudyTrackingService.recordDailyActivity(sim.userId, 20, new Date());
                } catch (e) {}
            }
            return { resultsData: { overallScore: 0, questionCount: 0, fallback: true } };
        }

        const avg = (arr: number[]) => arr.length ? Math.round(arr.reduce((a, b) => a + b, 0) / arr.length) : 50;
        const scores = {
            fluency: avg(session.performanceScores.fluency),
            grammar: avg(session.performanceScores.grammar),
            vocabulary: avg(session.performanceScores.vocabulary),
            pronunciation: avg(session.performanceScores.pronunciation),
            coherence: avg(session.performanceScores.coherence)
        };
        const overall = Math.round((scores.fluency + scores.grammar + scores.vocabulary + scores.pronunciation + scores.coherence) / 5);

        // Generate category-level strengths and weaknesses
        const strengths = ['Expression claire', 'Bonne prononciation'];
        const weaknesses = ['Améliorer la grammaire', 'Enrichir le vocabulaire'];
        
        const strengthsByCategory = {
            fluency: strengths.slice(0, 2),
            grammar: strengths.slice(0, 2),
            vocabulary: strengths.slice(0, 2),
            pronunciation: strengths.slice(0, 2),
            coherence: strengths.slice(0, 2)
        };

        const weaknessesByCategory = {
            fluency: weaknesses.slice(0, 2),
            grammar: weaknesses.slice(0, 2),
            vocabulary: weaknesses.slice(0, 2),
            pronunciation: weaknesses.slice(0, 2),
            coherence: weaknesses.slice(0, 2)
        };

        const detailedAnalysis = {
            overallScore: overall,
            strengths,
            weaknesses,
            strengthsByCategory,
            weaknessesByCategory,
            comprehensiveFeedback: 'Analyse partielle basée sur les réponses enregistrées.'
        };

        const sim = await prisma.voiceSimulation.update({
            where: { id: simulationId },
            data: {
                status: 'COMPLETED', aiEvaluationStatus: 'FAILED', aiEvaluationCompletedAt: new Date(),
                resultsData: { 
                    fallback: true, 
                    questionCount: session.questionCount, 
                    scores, 
                    askedQuestions: Array.from(session.askedQuestions.values()), 
                    responses: Array.from(session.questionResponses.values()),
                    detailedAnalysis,
                    strengthsByCategory,
                    weaknessesByCategory,
                    fluencyScore: scores.fluency,
                    grammarScore: scores.grammar,
                    vocabularyScore: scores.vocabulary,
                    pronunciationScore: scores.pronunciation,
                    coherenceScore: scores.coherence
                },
                overallScore: overall, 
                fluencyScore: scores.fluency, 
                grammarScore: scores.grammar, 
                vocabularyScore: scores.vocabulary, 
                pronunciationScore: scores.pronunciation, 
                coherenceScore: scores.coherence,
                feedback: 'Analyse partielle basée sur les réponses enregistrées.'
            }
        });
        // Increment quota when simulation is completed
        if (sim.userId) {
            await UsageTracker.incrementQuota(sim.userId, 'VOICE');
            try {
                const { StudyTrackingService } = require('../../StudyTrackingService');
                await StudyTrackingService.recordDailyActivity(sim.userId, 20, new Date());
            } catch (e) {}
        }
        return sim;
    }
}
