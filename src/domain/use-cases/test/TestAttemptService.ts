import { prisma } from '@infrastructure/prisma/connection';
import { NotFoundError, ValidationError, AuthorizationError } from '@interfaces/http/middleware/errorHandler';
import { StartTestResponse, SubmitTestRequest } from '@shared/types';
import { SubscriptionTier, TestAttemptStatus, TestStatus } from '@prisma/client';
import { logger } from '@shared/utils/logger';
import { AIService } from '../AiService';
import { cacheService } from '../CacheService';
import { TcfTefScoringService } from '../TcfTefScoringService';

export class TestAttemptService {
    /**
     * Start a test attempt
     */
    static async startTest(testId: string, userId: string): Promise<StartTestResponse> {
        try {
            const test = await prisma.test.findUnique({
                where: { id: testId },
                include: { questions: { orderBy: { order: 'asc' } } }
            });

            if (!test) throw new NotFoundError('Test not found');
            if (test.status !== TestStatus.PUBLISHED) throw new ValidationError('Test is not published');

            const user = await prisma.user.findUnique({ where: { id: userId }, select: { subscriptionTier: true } });
            if (!user) throw new NotFoundError('User not found');

            const tierHierarchy = { [SubscriptionTier.FREE]: 0, [SubscriptionTier.ESSENTIAL]: 1, [SubscriptionTier.PREMIUM]: 2, [SubscriptionTier.PRO]: 3 };
            if (tierHierarchy[user.subscriptionTier] < tierHierarchy[test.requiredTier]) {
                throw new AuthorizationError('Subscription upgrade required to take this test');
            }

            if (test.maxAttempts) {
                const attemptCount = await prisma.testAttempt.count({
                    where: { userId, testId, status: TestAttemptStatus.COMPLETED }
                });
                if (attemptCount >= test.maxAttempts) {
                    throw new ValidationError(`Maximum attempts (${test.maxAttempts}) reached for this test`);
                }
            }

            const existingAttempt = await prisma.testAttempt.findFirst({
                where: { userId, testId, status: TestAttemptStatus.IN_PROGRESS }
            });

            if (existingAttempt) {
                const questions = test.questions.map(q => ({
                    id: q.id, questionText: q.questionText, questionTextEn: q.questionTextEn,
                    type: q.type, options: q.options, points: q.points, order: q.order,
                    level: q.level, category: q.category
                }));
                return { attemptId: existingAttempt.id, questions: questions as any, timeLimit: test.duration * 60 };
            }

            const attempt = await prisma.testAttempt.create({
                data: { userId, testId, status: TestAttemptStatus.IN_PROGRESS, startedAt: new Date() }
            });

            const questions = test.questions.map(q => ({
                id: q.id, questionText: q.questionText, questionTextEn: q.questionTextEn,
                type: q.type, options: q.options, points: q.points, order: q.order,
                level: q.level, category: q.category
            }));

            logger.info('Test attempt started', { testId, userId, attemptId: attempt.id });
            return { attemptId: attempt.id, questions: questions as any, timeLimit: test.duration * 60 };
        } catch (error) {
            logger.error('Failed to start test', { testId, userId, error });
            throw error;
        }
    }

    /**
     * Submit test answers
     */
    static async submitTest(submitData: SubmitTestRequest, userId: string): Promise<{
        score: number; totalPoints: number; passed: boolean; feedback?: string;
    }> {
        try {
            const { attemptId, answers } = submitData;
            
            // Debug logging - log all incoming data
            logger.info('SUBMIT DEBUG - Raw answers received', { 
                attemptId, 
                answersCount: answers?.length || 0,
                answers: answers?.map(a => ({ 
                    questionId: a.questionId, 
                    answer: a.answer, 
                    answerType: typeof a.answer,
                    answerLength: a.answer?.length || 0
                })) || []
            });
            
            const attempt = await prisma.testAttempt.findUnique({
                where: { id: attemptId },
                include: { test: { include: { questions: true } } }
            });

            if (!attempt) throw new NotFoundError('Test attempt not found');
            if (attempt.userId !== userId) throw new AuthorizationError('Access denied');
            if (attempt.status !== TestAttemptStatus.IN_PROGRESS) throw new ValidationError('Test attempt is not in progress');

            let totalScore = 0;
            let totalPoints = 0;
            const questionAnswers = [];

            // Debug - log all question IDs
            logger.info('SUBMIT DEBUG - Test questions', {
                testId: attempt.testId,
                questionIds: attempt.test.questions.map(q => ({ id: q.id, type: q.type, text: q.questionText?.substring(0, 50) }))
            });

            for (const question of attempt.test.questions) {
                const userAnswer = answers.find(a => a.questionId === question.id);
                totalPoints += question.points;

                if (userAnswer) {
                    logger.info('SUBMIT DEBUG - Processing user answer', { 
                        questionId: question.id, 
                        questionType: question.type, 
                        userAnswer: userAnswer.answer, 
                        answerType: typeof userAnswer.answer,
                        questionIdsMatch: true 
                    });
                    const isCorrect = this.checkAnswer(question.correctAnswer, userAnswer.answer, question.type);
                    const pointsEarned = isCorrect ? question.points : 0;
                    totalScore += pointsEarned;

                    questionAnswers.push({
                        attemptId, questionId: question.id, answer: userAnswer.answer,
                        isCorrect, pointsEarned, timeSpent: userAnswer.timeSpent || 0
                    });
                } else {
                    logger.warn('No user answer found for question', { questionId: question.id, questionType: question.type });
                    questionAnswers.push({
                        attemptId, questionId: question.id, answer: null,
                        isCorrect: false, pointsEarned: 0, timeSpent: 0
                    });
                }
            }

            const scorePercentage = totalPoints > 0 ? (totalScore / totalPoints) * 100 : 0;
            const passed = scorePercentage >= attempt.test.passingScore;

            let aiFeedback: string | undefined = undefined;
            if (attempt.test.hasAIFeedback) {
                try {
                    aiFeedback = await this.generateAIFeedback(attempt, answers);
                } catch (aiError) {
                    logger.warn('Failed to generate AI feedback', { attemptId, error: aiError });
                }
            }

            let finalTimeSpent: number;
            if (submitData.timeSpent && submitData.timeSpent > 0) {
                finalTimeSpent = submitData.timeSpent;
            } else {
                finalTimeSpent = Math.floor((new Date().getTime() - attempt.startedAt.getTime()) / 1000);
            }

            // Calculate TCF 2026 compliant score
            let tcfScore;
            try {
                tcfScore = await TcfTefScoringService.calculateTcfScore(attemptId, userId);
                logger.info('TCF 2026 Score calculated', { 
                    attemptId, 
                    cefrLevel: tcfScore.cefrLevel,
                    scaledScore: tcfScore.scaledScore,
                    percentage: tcfScore.percentage
                });
            } catch (tcfError) {
                logger.warn('TCF scoring failed, falling back to basic scoring', { attemptId, error: tcfError });
            }

            // Use TCF score if available, otherwise fall back to percentage
            const finalScore = tcfScore?.percentage ?? scorePercentage;
            const cefrLevel = tcfScore?.cefrLevel;

            await prisma.testAttempt.update({
                where: { id: attemptId },
                data: {
                    status: TestAttemptStatus.COMPLETED,
                    completedAt: new Date(),
                    score: finalScore,
                    cefrLevel: cefrLevel,
                    timeSpent: finalTimeSpent,
                    answers: answers as any, // TypeScript needs casting for JSON maps
                    feedback: aiFeedback,
                    tcfData: tcfScore as any // Store full TCF scoring data
                }
            });

            try {
                const XPService = require('../XpService').default;
                const StatisticsService = require('../StatisticsService').default;
                const AchievementTriggerService = require('../AchievementTriggerService').AchievementTriggerService;
                const StudyTrackingService = require('../StudyTrackingService').StudyTrackingService;
                await XPService.awardTestCompletionXP(userId, attempt.testId, finalScore);
                await StatisticsService.incrementTestsCompleted(userId);
                await AchievementTriggerService.checkTestAchievements(userId, attempt.testId, finalScore);

                // Record daily activity for streak calculation
                const testDurationMinutes = Math.max(1, Math.round((finalTimeSpent || 0) / 60));
                await StudyTrackingService.recordDailyActivity(userId, testDurationMinutes, new Date());

                StatisticsService.updateUserStatistics(userId).catch((err: any) => {
                    logger.error('Failed to update user statistics', { userId, error: err.message });
                });
            } catch (xpError: any) {
                logger.error('Failed to award XP for test completion', { userId, testId: attempt.testId, score: finalScore, error: xpError.message });
            }

            const created = await prisma.testQuestionAnswer.createMany({ data: questionAnswers });
            logger.info('SUBMIT DEBUG - Answers stored in DB', { 
                count: created.count,
                questionAnswers: questionAnswers.map(qa => ({
                    questionId: qa.questionId,
                    answer: qa.answer,
                    answerType: typeof qa.answer,
                    isCorrect: qa.isCorrect
                }))
            });

            await cacheService.delete(`dashboard:user:${userId}`);

            await prisma.test.update({
                where: { id: attempt.testId },
                data: { completionCount: { increment: 1 }, averageScore: { set: scorePercentage } }
            });

            logger.info('Test submitted successfully', { testId: attempt.testId, userId, attemptId, score: scorePercentage });

            return { score: scorePercentage, totalPoints, passed, feedback: aiFeedback };
        } catch (error) {
            logger.error('Failed to submit test', { submitData, userId, error });
            throw error;
        }
    }

    private static checkAnswer(correctAnswer: any, userAnswer: any, questionType: string): boolean {
        switch (questionType) {
            case 'multiple-choice':
                const correctNum = typeof correctAnswer === 'string' ? parseInt(correctAnswer) : correctAnswer;
                const userNum = typeof userAnswer === 'string' ? parseInt(userAnswer) : userAnswer;
                const correctStr = String(correctAnswer);
                const userStr = String(userAnswer);
                return correctNum === userNum || correctStr === userStr;

            case 'true-false':
                const correctBool = typeof correctAnswer === 'string' ? correctAnswer.toLowerCase() === 'true' : correctAnswer;
                const userBool = typeof userAnswer === 'string' ? userAnswer.toLowerCase() === 'true' : userAnswer;
                const correctBoolStr = String(correctAnswer).toLowerCase();
                const userBoolStr = String(userAnswer).toLowerCase();
                return correctBool === userBool || correctBoolStr === userBoolStr;

            case 'fill-blank':
            case 'fill-in-the-blank':
                if (typeof correctAnswer === 'string' && typeof userAnswer === 'string') {
                    return correctAnswer.toLowerCase().trim() === userAnswer.toLowerCase().trim();
                }
                return correctAnswer === userAnswer;

            case 'essay':
                return false;

            default:
                return false;
        }
    }

    private static async generateAIFeedback(attempt: any, answers: any[]): Promise<string> {
        try {
            const questionsContext = attempt.test.questions.map((q: any) => ({
                id: q.id, text: q.questionText, type: q.type, correctAnswer: q.correctAnswer
            }));

            const userAnswersContext = answers.map((a: any) => ({
                questionId: a.questionId, answer: a.answer
            }));

            const formattedQnA = questionsContext.map((q: any, idx: number) => {
                const userAnswer = userAnswersContext.find((a: any) => a.questionId === q.id);
                return `Q${idx + 1}: ${q.text}\nRéponse de l'étudiant: ${userAnswer?.answer || 'Pas de réponse'}\nRéponse correcte: ${q.correctAnswer}`;
            }).join('\n\n');

            const prompt = `
Tu es un professeur de français expérimenté et bienveillant. Analyse les réponses d'un étudiant à un test et fournis un retour constructif et encourageant.

Test: ${attempt.test.title}
Niveau: ${attempt.test.level}
Catégorie: ${attempt.test.category}

Questions et réponses:
${formattedQnA}

Fournis un retour constructif qui:
1. Félicite l'étudiant pour ses efforts
2. Identifie les points forts
3. Suggère les domaines à améliorer
4. Donne des conseils pratiques pour progresser
5. Encourage l'étudiant à continuer

Réponds en français, de manière bienveillante et motivante.
`;


            return await AIService.generateContent(prompt);
        } catch (error) {
            logger.error('Error generating AI feedback', { error });
            throw error;
        }
    }
}
