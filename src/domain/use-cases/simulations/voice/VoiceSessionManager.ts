import { prisma } from '@infrastructure/prisma/connection';
import { cacheService } from '../../CacheService';
import fs from 'fs';
import path from 'path';

export interface SimulationSession {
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

export class VoiceSessionManager {
    private static readonly sessionCacheFile = path.join(process.cwd(), '.cache', 'voice-sessions.json');
    private static activeSessions: Map<string, SimulationSession> = new Map();

    public static getSession(simulationId: string): SimulationSession | undefined {
        return this.activeSessions.get(simulationId);
    }

    public static setSession(simulationId: string, session: SimulationSession): void {
        this.activeSessions.set(simulationId, session);
    }

    public static deleteSession(simulationId: string): void {
        this.activeSessions.delete(simulationId);
    }

    public static getAllSessions(): Map<string, SimulationSession> {
        return this.activeSessions;
    }

    public static invalidateUserSimulationCache(userId?: string | null) {
        try {
            if (!userId) return;
            const cacheKey = `voice-simulations:${userId}`;
            cacheService.delete(cacheKey);
        } catch (error) {
            console.warn('⚠️ Failed to invalidate voice simulation cache for user:', userId, error);
        }
    }

    public static buildSessionFromPrisma(simulationId: string, prismaSession: any): SimulationSession {
        const questionState = prismaSession?.question_state || {};
        const askedQuestions = new Map<string, any>();
        (questionState.askedQuestions || []).forEach((item: any) => {
            if (item?.questionId) askedQuestions.set(item.questionId, item);
        });

        const questionResponses = new Map<string, any>();
        (questionState.responses || []).forEach((item: any) => {
            if (item?.questionId) questionResponses.set(item.questionId, item);
        });

        const performanceScores = questionState.performanceScores || {
            fluency: [], grammar: [], vocabulary: [], pronunciation: [], coherence: []
        };

        return {
            simulationId,
            userId: '', // Associated user ID often not in the active session record directly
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

    public static async loadSessionState(simulationId: string, callId?: string) {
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

    public static serializeSessionForCache(session: SimulationSession) {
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

    public static hydrateSessionFromCache(record: any): SimulationSession | null {
        if (!record?.simulationId || !record?.assistantId || !record?.userId) return null;

        const askedQuestions = new Map<string, any>();
        (record.askedQuestions || []).forEach((item: any) => {
            const qId = item?.questionId || item?.id;
            if (qId) askedQuestions.set(qId, item);
        });

        const questionResponses = new Map<string, any>();
        (record.questionResponses || []).forEach((item: any) => {
            const qId = item?.questionId || item?.id;
            if (qId) questionResponses.set(qId, item);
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
                fluency: [], grammar: [], vocabulary: [], pronunciation: [], coherence: []
            },
            startTime: record.startTime ? new Date(record.startTime) : new Date(),
            lastPersistedAt: record.lastPersistedAt ? new Date(record.lastPersistedAt) : new Date()
        };
    }

    public static persistSessionsToDisk() {
        try {
            const cacheDir = path.dirname(this.sessionCacheFile);
            if (!fs.existsSync(cacheDir)) fs.mkdirSync(cacheDir, { recursive: true });

            const payload = Array.from(this.activeSessions.values()).map(session =>
                this.serializeSessionForCache(session)
            );

            fs.writeFileSync(this.sessionCacheFile, JSON.stringify({ sessions: payload }, null, 2), 'utf-8');
        } catch (error: any) {
            console.warn('⚠️ Unable to persist voice simulation sessions to disk:', error?.message || error);
        }
    }

    public static async loadSessionsFromDisk() {
        try {
            if (!fs.existsSync(this.sessionCacheFile)) return;

            const raw = await fs.promises.readFile(this.sessionCacheFile, 'utf-8');
            const parsed = JSON.parse(raw);
            (parsed?.sessions || []).forEach((record: any) => {
                const session = this.hydrateSessionFromCache(record);
                if (session) this.activeSessions.set(session.simulationId, session);
            });

            if ((parsed?.sessions || []).length > 0) {
                console.log(`♻️ Restored ${parsed.sessions.length} active voice simulation session(s) from disk cache`);
            }
        } catch (error: any) {
            console.warn('⚠️ Unable to restore voice simulation sessions from disk:', error?.message || error);
        }
    }
}
