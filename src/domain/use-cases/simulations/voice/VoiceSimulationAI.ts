import { prisma } from '@infrastructure/prisma/connection';
import vapiService from '../../VapiService';
import { VoiceSessionManager } from './VoiceSessionManager';
const mistralApiManager = require('@shared/utils/mistralApiManager').default || require('@shared/utils/mistralApiManager');

export class VoiceSimulationAI {
    // Per-simulation rate limit timestamps for fetchNextQuestion (in-memory).
    // Prevents the AI/student from spamming the question fetch endpoint.
    private static lastFetchAt: Map<string, number> = new Map();
    private static readonly MIN_FETCH_INTERVAL_MS = 8000; // 8 seconds between questions

    public static async handleFetchNextQuestion(
        simulationId: string,
        level: string,
        category?: string,
        excludeQuestionIds: string[] = [],
        callId?: string
    ): Promise<any> {
        try {
            // Rate limit: enforce minimum interval between question fetches per simulation
            const now = Date.now();
            const last = this.lastFetchAt.get(simulationId) || 0;
            const elapsed = now - last;
            if (last > 0 && elapsed < this.MIN_FETCH_INTERVAL_MS) {
                const waitSeconds = Math.ceil((this.MIN_FETCH_INTERVAL_MS - elapsed) / 1000);
                return {
                    success: false,
                    rateLimited: true,
                    retryAfterSeconds: waitSeconds,
                    guidance: `Attendez la réponse de l'étudiant avant de poser une nouvelle question.`
                };
            }
            this.lastFetchAt.set(simulationId, now);

            const { session, prismaSession } = await VoiceSessionManager.loadSessionState(simulationId, callId);
            if (!session) throw new Error('Active session not found');

            const elapsedSeconds = Math.floor((Date.now() - session.startTime.getTime()) / 1000);
            const normalizedRequestedLevel = (level || session.currentLevel || 'A1').toUpperCase();

            // Load the simulation's configured duration so percentage-based phases align correctly.
            // Falls back to 600s (10 minutes) if the simulation record can't be loaded.
            const simRecord = await prisma.voiceSimulation.findUnique({
                where: { id: simulationId },
                select: { duration: true }
            });
            const simulationDuration = simRecord?.duration && simRecord.duration > 0 ? simRecord.duration : 600;
            const timelineWindow = this.determineTimelineWindow(elapsedSeconds, simulationDuration);
            let levelToUse = timelineWindow.allowedLevels.includes(normalizedRequestedLevel)
                ? normalizedRequestedLevel
                : timelineWindow.fallbackLevel;

            const effectiveCategory = category || timelineWindow.preferredCategory;
            const questions = await vapiService.getRandomQuestions(levelToUse, 30);

            let filteredQuestions = effectiveCategory
                ? questions.filter((q: any) => (q.category || 'GENERAL').toString() === effectiveCategory)
                : questions;

            const askedQuestionIds = session.askedQuestions ? Array.from(session.askedQuestions.keys()) : [];

            // ANTI-MEMORIZATION: also exclude questions the same user saw in their last 5 simulations.
            // Prevents students from gaming the system by re-running simulations to memorize questions.
            let recentlySeenIds: string[] = [];
            try {
                const userId = session.userId;
                if (userId) {
                    const recentSims = await prisma.voiceSimulation.findMany({
                        where: { userId, id: { not: simulationId } },
                        orderBy: { createdAt: 'desc' },
                        take: 5,
                        select: { questionsData: true }
                    });
                    for (const r of recentSims) {
                        const responses = (r.questionsData as any)?.responses || [];
                        for (const resp of responses) {
                            if (resp.questionId) recentlySeenIds.push(resp.questionId);
                        }
                    }
                }
            } catch (e: any) {
                // Non-blocking: if this fails, just don't apply the cross-session filter
                console.warn('Recently-seen lookup failed:', e?.message);
            }

            const exclusionSet = new Set([...(excludeQuestionIds || []), ...askedQuestionIds, ...recentlySeenIds]);

            let availableQuestions = filteredQuestions.filter((q: any) => !exclusionSet.has(q.id || q.questionId || JSON.stringify(q)));

            if (availableQuestions.length === 0) {
                // Fallback logic
                for (const fallbackLevel of timelineWindow.allowedLevels) {
                    const fallbackQuestions = (await vapiService.getRandomQuestions(fallbackLevel, 40)).filter((q: any) => {
                        const qId = q.id || q.questionId || JSON.stringify(q);
                        return !exclusionSet.has(qId) && (!effectiveCategory || (q.category || 'GENERAL').toString() === effectiveCategory);
                    });
                    if (fallbackQuestions.length > 0) {
                        availableQuestions = fallbackQuestions;
                        levelToUse = fallbackLevel;
                        break;
                    }
                }
            }

            if (availableQuestions.length === 0) {
                availableQuestions = (await vapiService.getRandomQuestions('B1', 40)).filter((q: any) => !exclusionSet.has(q.id || q.questionId || JSON.stringify(q)));
            }

            const selectedQuestion = availableQuestions[Math.floor(Math.random() * availableQuestions.length)];
            const questionId = selectedQuestion.id || selectedQuestion.questionId || JSON.stringify(selectedQuestion);

            session.currentLevel = (selectedQuestion.level || levelToUse).toUpperCase();
            session.askedQuestions.set(questionId, {
                question: selectedQuestion.question || selectedQuestion.text || selectedQuestion.questionText,
                level: selectedQuestion.level || levelToUse,
                category: selectedQuestion.category || effectiveCategory || 'GENERAL',
                timestamp: new Date()
            });
            session.questionCount++;

            if (prismaSession && callId) {
                const questionState = prismaSession.question_state || { askedQuestions: [], questionCount: 0 };
                questionState.askedQuestions.push({
                    questionId,
                    question: selectedQuestion.question || selectedQuestion.text || selectedQuestion.questionText,
                    level: selectedQuestion.level || levelToUse,
                    category: selectedQuestion.category || category || 'GENERAL',
                    timestamp: new Date().toISOString()
                });
                questionState.questionCount = (questionState.questionCount || 0) + 1;
                questionState.currentLevel = session.currentLevel;
                await prisma.vapiActiveSession.updateMany({ where: { callId }, data: { question_state: questionState } });
            }

            VoiceSessionManager.setSession(simulationId, session);

            return {
                question: selectedQuestion.question || selectedQuestion.text || selectedQuestion.questionText || '',
                questionId,
                level: selectedQuestion.level || levelToUse,
                category: selectedQuestion.category || category || 'GENERAL',
                availableCount: availableQuestions.length
            };
        } catch (error) {
            console.error('Error fetching next question:', error);
            throw error;
        }
    }

    private static determineTimelineWindow(elapsedSeconds: number, totalDuration?: number) {
        // Default to 10 minutes (600s) if no duration provided
        const duration = totalDuration || 600;
        const progress = elapsedSeconds / duration;

        if (progress < 0.3) {
            return { phase: 'A', allowedLevels: ['A1', 'A2'], fallbackLevel: 'A1', preferredCategory: 'GENERAL' };
        } else if (progress < 0.7) {
            return { phase: 'B', allowedLevels: ['B1', 'B2'], fallbackLevel: 'B1', preferredCategory: 'WORK' };
        } else {
            return { phase: 'C', allowedLevels: ['B2', 'C1', 'C2'], fallbackLevel: 'B2', preferredCategory: 'IMMIGRATION' };
        }
    }

    public static async handleStoreQuestionResponse(
        simulationId: string,
        questionId: string,
        questionText: string,
        questionLevel: string,
        questionCategory: string | undefined,
        studentResponse: string,
        timestamp?: string,
        callId?: string
    ): Promise<any> {
        const { session, prismaSession } = await VoiceSessionManager.loadSessionState(simulationId, callId);
        if (!session) throw new Error('Active session not found');

        // VALIDITY: reject responses that are too short to be meaningfully scored.
        // Minimum: 4 words OR 15 characters. Below this, ask the AI to re-prompt.
        const trimmed = (studentResponse || '').trim();
        const wordCount = trimmed.split(/\s+/).filter(Boolean).length;
        const tooShort = wordCount < 4 || trimmed.length < 15;
        if (tooShort) {
            return {
                success: false,
                rejected: true,
                reason: 'response_too_short',
                guidance: 'La réponse est trop courte. Demandez à l\'étudiant de développer davantage.',
                questionId
            };
        }

        const responseData = {
            questionId,
            questionText,
            questionLevel: questionLevel || session.currentLevel,
            questionCategory: questionCategory || 'GENERAL',
            studentResponse: trimmed,
            timestamp: timestamp ? new Date(timestamp) : new Date()
        };

        session.questionResponses.set(questionId, responseData);
        VoiceSessionManager.setSession(simulationId, session);

        if (callId && prismaSession) {
            const questionState = prismaSession.question_state || { responses: [] };
            questionState.responses.push({ ...responseData, timestamp: timestamp || new Date().toISOString() });
            await prisma.vapiActiveSession.updateMany({ where: { callId }, data: { question_state: questionState } });
        }

        const simulation = await prisma.voiceSimulation.findUnique({ where: { id: simulationId }, select: { questionsData: true } });
        const currentQuestionsData = (simulation?.questionsData as any) || {};
        currentQuestionsData.responses = currentQuestionsData.responses || [];
        currentQuestionsData.responses.push(responseData);

        await prisma.voiceSimulation.update({ where: { id: simulationId }, data: { questionsData: currentQuestionsData } });

        return { success: true, questionId, responseCount: session.questionResponses.size };
    }

    public static async handleAnalyzeResponse(
        simulationId: string,
        questionId: string,
        studentResponse: string,
        questionLevel: string,
        conversationContext?: string,
        callId?: string
    ): Promise<any> {
        const { session, prismaSession } = await VoiceSessionManager.loadSessionState(simulationId, callId);
        if (!session) throw new Error('Active session not found');

        const analysis = await this.analyzeResponseRealTime(studentResponse, questionLevel, conversationContext);

        const responseData = session.questionResponses.get(questionId);
        if (responseData) {
            responseData.analysis = analysis;
            session.questionResponses.set(questionId, responseData);
        }

        session.performanceScores.fluency.push(analysis.fluencyScore);
        session.performanceScores.grammar.push(analysis.grammarScore);
        session.performanceScores.vocabulary.push(analysis.vocabularyScore);
        session.performanceScores.pronunciation.push(analysis.pronunciationScore);
        session.performanceScores.coherence.push(analysis.coherenceScore);

        if (callId && prismaSession) {
            const questionState = prismaSession.question_state || {};
            questionState.performanceScores = session.performanceScores;
            questionState.responses = questionState.responses || [];
            const idx = questionState.responses.findIndex((r: any) => r.questionId === questionId);
            if (idx >= 0) questionState.responses[idx].analysis = analysis;
            await prisma.vapiActiveSession.updateMany({ where: { callId }, data: { question_state: questionState } });
        }

        this.updateDifficultyLevel(session, analysis.overallScore);
        VoiceSessionManager.setSession(simulationId, session);

        return {
            success: true,
            analysis: { ...analysis, suggestedNextLevel: session.currentLevel }
        };
    }

    private static updateDifficultyLevel(session: any, avgScore: number) {
        if (avgScore >= 75 && session.currentLevel === 'A1') session.currentLevel = 'A2';
        else if (avgScore >= 75 && session.currentLevel === 'A2') session.currentLevel = 'B1';
        else if (avgScore >= 80 && session.currentLevel === 'B1') session.currentLevel = 'B2';
        else if (avgScore < 50 && session.currentLevel !== 'A1') {
            const levels = ['A1', 'A2', 'B1', 'B2'];
            const currentIndex = levels.indexOf(session.currentLevel);
            if (currentIndex > 0) session.currentLevel = levels[currentIndex - 1];
        }
    }

    public static async handleGetNextDifficultyLevel(
        simulationId: string,
        currentLevel: string,
        performanceScores: any,
        callId?: string
    ): Promise<any> {
        const { session, prismaSession } = await VoiceSessionManager.loadSessionState(simulationId, callId);
        if (!session) throw new Error('Active session not found');

        const sourceScores = (performanceScores && Object.keys(performanceScores).length > 0)
            ? performanceScores
            : (prismaSession?.question_state?.performanceScores || session.performanceScores);

        const avgScore = this.calculateAverageScore(sourceScores);
        const levels = ['A1', 'A2', 'B1', 'B2'];
        const currentIndex = levels.indexOf(currentLevel);

        let nextLevel = currentLevel;
        if (avgScore >= 80 && currentIndex < levels.length - 1) nextLevel = levels[currentIndex + 1];
        else if (avgScore >= 65 && currentIndex < levels.length - 1) nextLevel = levels[currentIndex + 1];
        else if (avgScore < 50 && currentIndex > 0) nextLevel = levels[currentIndex - 1];

        session.currentLevel = nextLevel;
        VoiceSessionManager.setSession(simulationId, session);

        return { nextLevel, currentLevel, averageScore: avgScore.toFixed(1) };
    }

    private static calculateAverageScore(scores: any): number {
        const normalize = (v: any) => Array.isArray(v) ? (v.length ? v.reduce((a, b) => a + Number(b), 0) / v.length : 0) : Number(v) || 0;
        return (normalize(scores.fluency) + normalize(scores.grammar) + normalize(scores.vocabulary) + normalize(scores.pronunciation) + normalize(scores.coherence)) / 5;
    }

    public static async handleGetQuestionCount(simulationId: string, callId?: string): Promise<any> {
        const { session } = await VoiceSessionManager.loadSessionState(simulationId, callId);
        if (!session) throw new Error('Active session not found');

        // Load actual configured duration from DB instead of hardcoded 300s
        const simRecord = await prisma.voiceSimulation.findUnique({
            where: { id: simulationId },
            select: { duration: true }
        });
        const totalDuration = simRecord?.duration && simRecord.duration > 0 ? simRecord.duration : 600;

        const elapsedTime = (Date.now() - session.startTime.getTime()) / 1000;
        const remainingTime = Math.max(0, totalDuration - elapsedTime);

        // Target ~1 question per minute. shouldAskMore is true while time remains
        // and we haven't hit a generous upper bound (questions/min * 1.5)
        const targetQuestions = Math.ceil(totalDuration / 60);
        const upperBound = Math.ceil(targetQuestions * 1.5);
        const shouldAskMore = remainingTime > 30 && session.questionCount < upperBound;

        return {
            elapsedTime: Math.round(elapsedTime),
            remainingTime: Math.round(remainingTime),
            shouldAskMore
            // NOTE: questionCount intentionally NOT exposed - prevents the AI/student
            // from gaming the count. The AI decides based on shouldAskMore + remainingTime.
        };
    }

    public static async analyzeResponseRealTime(studentResponse: string, questionLevel: string, conversationContext?: string): Promise<any> {
        try {
            const prompt = `Analysez cette réponse d'un candidat (niveau ${questionLevel}) et fournissez un JSON avec: overallScore, fluencyScore, grammarScore, vocabularyScore, pronunciationScore, coherenceScore, strengths[], weaknesses[], recommendations[], feedback.\nREPONSE: ${studentResponse}\nCONTEXTE: ${conversationContext || ''}`;
            const response = await mistralApiManager.generateContent(prompt, { model: 'mistral-small-latest', temperature: 0.3 });
            let cleanedText = response.trim().replace(/```json\n?/g, '').replace(/```\n?/g, '');
            return JSON.parse(cleanedText);
        } catch (error) {
            console.error('AI Analysis error:', error);
            return { overallScore: 50, fluencyScore: 50, grammarScore: 50, vocabularyScore: 50, pronunciationScore: 50, coherenceScore: 50 };
        }
    }
}
