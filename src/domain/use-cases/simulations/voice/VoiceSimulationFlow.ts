import { prisma } from '@infrastructure/prisma/connection';
import vapiService from '../../VapiService';
import { VoiceSessionManager, SimulationSession } from './VoiceSessionManager';
import { VoiceSimulationEmail } from './VoiceSimulationEmail';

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
                if (sim.status === 'ACTIVE' && (!sim.vapiSessionId || isPlaceholder)) {
                    return { simulation: sim, resume: true, previousCallId: isPlaceholder ? sim.vapiSessionId : null };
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
                const voices = vapiService.getVoiceOptions().filter(v => v.gender === result.simulation.voicePreference);
                voiceId = (voices.length ? voices : vapiService.getVoiceOptions())[Math.floor(Math.random() * voices.length)].id;
            }

            let selectedVoice = vapiService.getVoiceById(voiceId) || vapiService.getVoiceOptions()[0];
            const assistantId = selectedVoice.assistantId;
            if (!assistantId) throw new Error(`No assistantId for voice: ${voiceId}`);

            const { systemPrompt, tools } = vapiService.getVoiceSimulationConfig(progressiveQuestions);
            const overrides = {
                model: { messages: [{ role: 'system', content: systemPrompt }], tools, temperature: 0.7, maxTokens: 150 },
                firstMessageMode: 'assistant-speaks-first-with-model-generated-message',
                silenceTimeoutSeconds: 60, maxDurationSeconds: 600,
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

            await prisma.voiceSimulation.update({
                where: { id: simulationId },
                data: { questionsData: { voiceId, voiceName: selectedVoice.name, ...progressiveQuestions } }
            });

            return { simulation: result.simulation, call, assistant: { id: assistantId } };
        } catch (error) {
            console.error('Error starting simulation:', error);
            throw error;
        }
    }

    public static async endSimulation(simulationId: string, callIdOverride?: string, clientTranscript?: string): Promise<any> {
        try {
            const sim = await prisma.voiceSimulation.findUnique({ where: { id: simulationId }, select: { vapiSessionId: true } });
            if (!sim) throw new Error('Simulation not found');

            const session = VoiceSessionManager.getSession(simulationId);
            const callId = callIdOverride || session?.callId || sim.vapiSessionId;

            if (!callId) {
                const results = await this.generateFallbackResults(simulationId, session);
                await VoiceSimulationEmail.sendResultsEmail(results);
                VoiceSessionManager.deleteSession(simulationId);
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
            await prisma.voiceSimulation.update({ where: { id: simulationId }, data: { status: 'COMPLETED', aiEvaluationStatus: 'FAILED' } });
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

        return await prisma.voiceSimulation.update({
            where: { id: simulationId },
            data: {
                status: 'COMPLETED', aiEvaluationStatus: 'FAILED', aiEvaluationCompletedAt: new Date(),
                resultsData: { fallback: true, questionCount: session.questionCount, scores, askedQuestions: Array.from(session.askedQuestions.values()), responses: Array.from(session.questionResponses.values()) },
                overallScore: overall, fluencyScore: scores.fluency, grammarScore: scores.grammar, vocabularyScore: scores.vocabulary, pronunciationScore: scores.pronunciation, coherenceScore: scores.coherence,
                feedback: 'Analyse partielle basée sur les réponses enregistrées.'
            }
        });
    }
}
