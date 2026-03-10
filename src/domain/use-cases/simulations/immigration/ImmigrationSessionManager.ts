import { prisma } from '@infrastructure/prisma/connection';
import { logger } from '@shared/utils/logger';

export interface ImmigrationSession {
    simulationId: string;
    userId: string;
    assistantId: string;
    callId: string;
    country: string;
    immigrationType: string;
    topic: string;
    askedQuestions: Map<string, any>;
    questionResponses: Map<string, any>;
    currentLevel: string;
    questionCount: number;
    performanceScores: {
        relevance: number[];
        completeness: number[];
        clarity: number[];
        language: number[];
        credibility: number[];
    };
    preferences: any;
    startTime: Date;
    needsTopicDiscovery: boolean;
    topicDiscoveryCompleted: boolean;
    topicCaptureAsked: boolean;
}

const activeImmigrationSessions = new Map<string, ImmigrationSession>();

export class ImmigrationSessionManager {
    public static getSession(sessionId: string): ImmigrationSession | undefined {
        return activeImmigrationSessions.get(sessionId);
    }

    public static setSession(sessionId: string, session: ImmigrationSession): void {
        activeImmigrationSessions.set(sessionId, session);
    }

    public static deleteSession(sessionId: string): void {
        activeImmigrationSessions.delete(sessionId);
    }

    public static async loadSessionState(sessionId: string, callId?: string): Promise<{ session: ImmigrationSession | null, prismaSession: any | null }> {
        let session = activeImmigrationSessions.get(sessionId);
        let prismaSession = null;

        if (callId) {
            prismaSession = await prisma.vapiActiveSession.findFirst({ where: { callId } });
            if (prismaSession && !session) {
                session = this.buildSessionFromPrisma(sessionId, prismaSession);
                activeImmigrationSessions.set(sessionId, session);
            }
        }

        if (!session) {
            const simulation = await prisma.immigrationSimulation.findUnique({ where: { id: sessionId } }) as any;
            if (simulation?.vapiSessionId) {
                prismaSession = prismaSession || await prisma.vapiActiveSession.findFirst({ where: { callId: simulation.vapiSessionId } });
                if (prismaSession) {
                    session = this.buildSessionFromPrisma(sessionId, prismaSession);
                    activeImmigrationSessions.set(sessionId, session);
                }
            }
        }

        return { session: session || null, prismaSession };
    }

    public static buildSessionFromPrisma(sessionId: string, prismaSession: any): ImmigrationSession {
        const state = prismaSession.question_state || {};
        const askedQuestions = new Map();
        (state.askedQuestions || []).forEach((q: any) => askedQuestions.set(q.id || q.questionId, q));

        const questionResponses = new Map();
        (state.responses || []).forEach((r: any) => questionResponses.set(r.questionId, r));

        return {
            simulationId: sessionId,
            userId: prismaSession.userId || '',
            assistantId: prismaSession.assistantId || '',
            callId: prismaSession.callId,
            country: state.country || '',
            immigrationType: state.immigrationType || '',
            topic: state.topic || state.currentTopic || '',
            askedQuestions,
            questionResponses,
            currentLevel: state.currentLevel || 'B1',
            questionCount: state.questionCount || (state.askedQuestions?.length || 0),
            performanceScores: state.performanceScores || {
                relevance: [], completeness: [], clarity: [], language: [], credibility: []
            },
            preferences: state.preferences || {},
            startTime: new Date(prismaSession.createdAt),
            needsTopicDiscovery: state.needsTopicDiscovery ?? false,
            topicDiscoveryCompleted: state.topicDiscoveryCompleted ?? true,
            topicCaptureAsked: state.topicCaptureAsked ?? false
        };
    }

    public static extractSessionPreferences(session: any) {
        const preferences: any = {
            topic: null, normalizedTopic: null, bookingType: session?.bookingType || null,
            requirements: [], country: session?.country || null, voicePreference: session?.voicePreference || null
        };

        const collect = (data: any) => {
            if (!data) return;
            if (typeof data === 'string') { try { data = JSON.parse(data); } catch (e) { return; } }
            if (data.topic) preferences.topic = data.topic;
            if (Array.isArray(data.requirements)) preferences.requirements = data.requirements;
            if (data.country) preferences.country = data.country;
            if (data.voicePreference) preferences.voicePreference = data.voicePreference;
        };

        collect(session?.questionsData);
        if (session?.personalInfo) {
            try {
                const info = typeof session.personalInfo === 'string' ? JSON.parse(session.personalInfo) : session.personalInfo;
                collect(info?.questionsData);
                if (info.topic) preferences.topic = info.topic;
                if (Array.isArray(info.requirements)) preferences.requirements = info.requirements;
                if (info.country) preferences.country = info.country;
            } catch (e) { }
        }

        if (!preferences.topic && session?.immigrationType) preferences.topic = session.immigrationType;
        preferences.normalizedTopic = this.normalizeTopic(preferences.topic);
        preferences.country = preferences.country || session?.country || null;
        preferences.requiresTopicDiscovery = !preferences.normalizedTopic;
        return preferences;
    }

    private static normalizeTopic(value: string | null) {
        if (!value) return null;
        const key = value.toLowerCase();
        const map: any = {
            immigration: 'immigration', general: 'immigration', work: 'work', skilled_worker: 'work',
            work_permit: 'work', school: 'student', student: 'student', relocation: 'family',
            family: 'family', family_reunification: 'family'
        };
        return map[key] || key;
    }
}
