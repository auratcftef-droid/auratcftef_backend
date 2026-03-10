import { prisma } from '@infrastructure/prisma/connection';
import { logger } from '@shared/utils/logger';
import { ValidationError, NotFoundError } from '@shared/utils/errors';
import { ImmigrationScenarioService } from './ImmigrationScenarioService';
import { ImmigrationSessionManager } from './ImmigrationSessionManager';
import { ImmigrationAI } from './ImmigrationAI';
import { ImmigrationEmail } from './ImmigrationEmail';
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
                currentQuestionIndex: 0, duration: 300,
                // Fields added in schema migration:
                scheduledDate: scheduledDateTime,
                agentDifficulty: data.agentDifficulty || 'standard',
                immigrationSubType: data.immigrationSubType || null,
            } as any
        });

        ImmigrationEmail.sendBookingConfirmation(session).catch(e => logger.warn('Email failed', e));

        return {
            id: session.id, country, immigrationType, status: 'SCHEDULED',
            duration: 300, totalQuestions: questions.length,
            welcomeMessage: ImmigrationScenarioService.generateWelcomeMessage(country, immigrationType, level),
            scheduledDate: scheduledDateTime
        };
    }

    public static async startSession(sessionId: string, userId: string) {
        const existing = await prisma.immigrationSimulation.findFirst({ where: { id: sessionId, userId } });
        if (!existing) throw new NotFoundError('Session not found');

        if (existing.status === 'ACTIVE') {
            const { session } = await ImmigrationSessionManager.loadSessionState(sessionId);
            return { id: existing.id, status: 'ACTIVE', resumed: true, currentQuestionIndex: session?.questionCount || 0 };
        }

        const preferences = ImmigrationSessionManager.extractSessionPreferences(existing);
        const session = {
            simulationId: sessionId, userId, assistantId: '', callId: '',
            country: existing.country, immigrationType: existing.immigrationType,
            topic: preferences.normalizedTopic || existing.immigrationType,
            askedQuestions: new Map(), questionResponses: new Map(),
            currentLevel: existing.level || 'B1', questionCount: 0,
            performanceScores: { relevance: [], completeness: [], clarity: [], language: [], credibility: [] },
            preferences, startTime: new Date(), needsTopicDiscovery: !preferences.normalizedTopic,
            topicDiscoveryCompleted: !!preferences.normalizedTopic, topicCaptureAsked: false
        };

        ImmigrationSessionManager.setSession(sessionId, session as any);
        await prisma.immigrationSimulation.update({ where: { id: sessionId }, data: { status: 'IN_PROGRESS', startedAt: new Date() } });

        return { id: sessionId, status: 'IN_PROGRESS', welcomeMessage: ImmigrationScenarioService.generateWelcomeMessage(existing.country, existing.immigrationType, existing.level) };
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

    public static async completeSession(sessionId: string, userId: string, callIdOverride?: string) {
        const session = await prisma.immigrationSimulation.findUnique({ where: { id: sessionId, userId } });
        if (!session) throw new NotFoundError('Session not found');

        const callId = callIdOverride || (session as any).vapiSessionId;
        if (callId && !callId.startsWith('web-call-') && !callId.startsWith('pending_')) {
            try { await getVapiService().endCall(callId); } catch (e) { }
        }

        const questions = JSON.parse(session.questions || '[]');
        const responses = JSON.parse(session.responses || '{}');
        const results = ImmigrationAI.calculateFinalResults(questions, responses);
        const report = await ImmigrationAI.generateImmigrationReport(session, results);

        await prisma.immigrationSimulation.update({
            where: { id: sessionId },
            data: { status: 'COMPLETED', finalScore: results.totalScore, finalReport: JSON.stringify(report) }
        });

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
