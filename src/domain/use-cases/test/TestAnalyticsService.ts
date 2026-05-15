import { prisma } from '@infrastructure/prisma/connection';
import { NotFoundError, AuthorizationError, ValidationError } from '@interfaces/http/middleware/errorHandler';
import { PaginationParams } from '@shared/types';
import { TestAttemptStatus } from '@prisma/client';
import { logger } from '@shared/utils/logger';

export class TestAnalyticsService {
    /**
     * Get user's test attempts
     */
    static async getUserTestAttempts(userId: string, pagination: PaginationParams) {
        try {
            const { page = 1, limit = 10, sortBy = 'createdAt', sortOrder = 'desc' } = pagination;
            const total = await prisma.testAttempt.count({ where: { userId } });
            const attempts = await prisma.testAttempt.findMany({
                where: { userId },
                include: {
                    test: { select: { id: true, title: true, type: true, level: true, category: true, passingScore: true } }
                },
                orderBy: { [sortBy]: sortOrder },
                skip: (page - 1) * limit,
                take: limit
            });

            return { attempts, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
        } catch (error) {
            logger.error('Failed to get user test attempts', { userId, error });
            throw error;
        }
    }

    /**
     * Get comprehensive test history with progression
     */
    static async getUserTestHistory(
        userId: string,
        filters?: { testId?: string; startDate?: Date; endDate?: Date; minScore?: number; maxScore?: number; category?: string; }
    ): Promise<any> {
        try {
            const where: any = { userId, status: TestAttemptStatus.COMPLETED };
            if (filters?.testId) where.testId = filters.testId;
            if (filters?.startDate || filters?.endDate) {
                where.completedAt = {};
                if (filters.startDate) where.completedAt.gte = filters.startDate;
                if (filters.endDate) where.completedAt.lte = filters.endDate;
            }

            const attempts = await prisma.testAttempt.findMany({
                where,
                include: {
                    test: {
                        select: { id: true, title: true, type: true, level: true, category: true, passingScore: true, questions: { select: { id: true, type: true, category: true, points: true } } }
                    },
                    questions: { include: { question: { select: { id: true, type: true, category: true, points: true } } } }
                },
                orderBy: { completedAt: 'desc' }
            });

            const progressionData: any[] = [];
            const testGroups: Record<string, any[]> = {};
            const sectionProgress: Record<string, number[]> = {};

            attempts.forEach((attempt) => {
                const totalPoints = attempt.test.questions.reduce((sum, q) => sum + q.points, 0);
                const earnedPoints = attempt.questions.reduce((sum, qa) => sum + (qa.isCorrect ? (qa.question?.points || 0) : 0), 0);
                const percentage = totalPoints > 0 ? Math.round((earnedPoints / totalPoints) * 100) : 0;

                if (!testGroups[attempt.testId]) testGroups[attempt.testId] = [];
                testGroups[attempt.testId].push({ attemptId: attempt.id, score: percentage, date: attempt.completedAt, earnedPoints, totalPoints });

                const sectionScores: Record<string, { correct: number; total: number }> = {};
                attempt.questions.forEach(qa => {
                    const section = (qa.question?.category as any) || (qa.question?.type as any) || 'Autre';
                    if (!sectionScores[section]) sectionScores[section] = { correct: 0, total: 0 };
                    sectionScores[section].total += qa.question?.points || 0;
                    if (qa.isCorrect) sectionScores[section].correct += qa.question?.points || 0;
                });

                Object.keys(sectionScores).forEach(section => {
                    if (!sectionProgress[section]) sectionProgress[section] = [];
                    const sectionPercentage = sectionScores[section].total > 0 ? Math.round((sectionScores[section].correct / sectionScores[section].total) * 100) : 0;
                    sectionProgress[section].push(sectionPercentage);
                });

                progressionData.push({
                    attemptId: attempt.id, testId: attempt.testId, testTitle: attempt.test.title, testCategory: attempt.test.category,
                    testLevel: attempt.test.level, score: percentage, date: attempt.completedAt?.toISOString() || attempt.startedAt.toISOString(),
                    earnedPoints, totalPoints, correctAnswers: attempt.questions.filter(qa => qa.isCorrect).length,
                    totalQuestions: attempt.questions.length, duration: attempt.timeSpent || 0
                });
            });

            const progressionTrends: Record<string, any> = {};
            Object.keys(testGroups).forEach(testId => {
                const testAttempts = testGroups[testId].sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
                if (testAttempts.length > 1) {
                    const firstScore = testAttempts[0].score;
                    const lastScore = testAttempts[testAttempts.length - 1].score;
                    const improvement = lastScore - firstScore;
                    const trend = improvement > 0 ? 'improving' : improvement < 0 ? 'declining' : 'stable';
                    progressionTrends[testId] = {
                        attempts: testAttempts.length, firstScore, lastScore, improvement, trend,
                        averageScore: Math.round(testAttempts.reduce((sum, a) => sum + a.score, 0) / testAttempts.length),
                        bestScore: Math.max(...testAttempts.map(a => a.score)),
                        progression: testAttempts.map(a => ({ date: a.date, score: a.score }))
                    };
                }
            });

            const totalAttempts = attempts.length;
            const averageScore = totalAttempts > 0 ? Math.round(progressionData.reduce((sum, d) => sum + d.score, 0) / totalAttempts) : 0;
            const bestScore = progressionData.length > 0 ? Math.max(...progressionData.map(d => d.score)) : 0;

            const passedAttempts = attempts.filter(attempt => {
                const totalPoints = attempt.test.questions.reduce((sum, q) => sum + q.points, 0);
                const earnedPoints = attempt.questions.reduce((sum, qa) => sum + (qa.isCorrect ? (qa.question?.points || 0) : 0), 0);
                const percentage = totalPoints > 0 ? Math.round((earnedPoints / totalPoints) * 100) : 0;
                const passingScore = attempt.test.passingScore || 60;
                const passed = percentage >= passingScore;
                logger.info('DEBUG successRate calc', { attemptId: attempt.id, totalPoints, earnedPoints, percentage, passingScore, passed });
                return passed;
            }).length;
            const successRate = totalAttempts > 0 ? Math.round((passedAttempts / totalAttempts) * 100) : 0;
            logger.info('DEBUG successRate result', { totalAttempts, passedAttempts, successRate });

            let averageProgression = 0;
            if (Object.keys(progressionTrends).length > 0) {
                const improvements = Object.values(progressionTrends).map((t: any) => t.improvement).filter(i => !isNaN(i));
                if (improvements.length > 0) averageProgression = Math.round(improvements.reduce((sum, i) => sum + i, 0) / improvements.length);
            }

            return {
                attempts: progressionData,
                statistics: { totalAttempts, averageScore, bestScore, successRate, averageProgression, totalTests: Object.keys(testGroups).length },
                progressionTrends,
                sectionProgress: Object.keys(sectionProgress).map(section => ({
                    section, scores: sectionProgress[section],
                    average: sectionProgress[section].length > 0 ? Math.round(sectionProgress[section].reduce((sum, s) => sum + s, 0) / sectionProgress[section].length) : 0,
                    trend: sectionProgress[section].length > 1 ? (sectionProgress[section][sectionProgress[section].length - 1] - sectionProgress[section][0] > 0 ? 'improving' : 'stable') : 'stable'
                }))
            };
        } catch (error) {
            logger.error('Failed to get user test history', { userId, error });
            throw error;
        }
    }

    /**
     * Get test results with correct answers for a specific test
     */
    static async getTestResults(testId: string, userId: string): Promise<any> {
        try {
            const attempt = await prisma.testAttempt.findFirst({
                where: { testId, userId, status: TestAttemptStatus.COMPLETED },
                include: { test: { include: { questions: { orderBy: { order: 'asc' } } } }, questions: { include: { question: true } } },
                orderBy: { completedAt: 'desc' }
            });

            if (!attempt) throw new NotFoundError('No completed test attempt found');

            const questions = attempt.test.questions.map(question => {
                const userAnswer = attempt.questions.find(a => a.questionId === question.id);
                return {
                    id: question.id, questionText: question.questionText, type: question.type, options: question.options,
                    correctAnswer: question.correctAnswer, userAnswer: userAnswer?.answer || null, isCorrect: userAnswer?.isCorrect || false,
                    points: question.points, explanation: question.explanation
                };
            });

            return {
                id: attempt.id, testId: attempt.testId, testTitle: attempt.test.title, testDescription: attempt.test.description || '',
                score: attempt.score || 0, maxScore: attempt.test.questions.reduce((sum, q) => sum + q.points, 0),
                percentage: attempt.score || 0, status: attempt.status, startedAt: attempt.startedAt.toISOString(),
                completedAt: attempt.completedAt?.toISOString() || '', duration: attempt.timeSpent || 0,
                correctAnswers: questions.filter(q => q.isCorrect).length, totalQuestions: questions.length, questions
            };
        } catch (error) {
            logger.error('Failed to get test results', { testId, userId, error });
            throw error;
        }
    }

    /**
     * Get comprehensive test analysis for a test attempt
     */
    static async getTestAnalysis(attemptId: string, userId: string): Promise<any> {
        try {
            const attempt = await prisma.testAttempt.findUnique({
                where: { id: attemptId },
                include: {
                    test: { include: { questions: { orderBy: { order: 'asc' } } } },
                    questions: { include: { question: true } }
                }
            });

            if (!attempt) throw new NotFoundError('Test attempt not found');
            if (attempt.userId !== userId) throw new AuthorizationError('Access denied');
            if (attempt.status !== TestAttemptStatus.COMPLETED) throw new ValidationError('Test attempt is not completed');

            const totalQuestions = attempt.test.questions.length;
            const correctAnswers = attempt.questions.filter(qa => qa.isCorrect).length;
            const totalPoints = attempt.test.questions.reduce((sum, q) => sum + q.points, 0);
            const earnedPoints = attempt.questions.reduce((sum, qa) => sum + (qa.isCorrect ? (qa.question?.points || 0) : 0), 0);
            const overallScore = totalPoints > 0 ? Math.round((earnedPoints / totalPoints) * 100) : 0;
            const averageTimePerQuestion = attempt.timeSpent && totalQuestions > 0 ? Math.round(attempt.timeSpent / totalQuestions) : 0;

            const questionsBySection: Record<string, any[]> = {};
            attempt.test.questions.forEach(question => {
                const section = (question as any).section || question.type || question.category || 'Autre';
                if (!questionsBySection[section]) questionsBySection[section] = [];
                const userAnswer = attempt.questions.find(a => a.questionId === question.id);
                questionsBySection[section].push({ question, userAnswer, isCorrect: userAnswer?.isCorrect || false });
            });

            const sectionScores: Record<string, any> = {};
            const incorrectQuestionsBySection: Record<string, any[]> = {};
            const timeBySection: Record<string, number[]> = {};
            const timeByQuestion: Array<{ questionId: string; questionText: string; timeSpent: number; isCorrect: boolean }> = [];

            Object.keys(questionsBySection).forEach(section => {
                const sectionQuestions = questionsBySection[section];
                const sectionTotalPoints = sectionQuestions.reduce((sum, item) => sum + (item.question.points || 0), 0);
                const sectionEarnedPoints = sectionQuestions.reduce((sum, item) => sum + (item.isCorrect ? (item.question.points || 0) : 0), 0);
                const sectionScore = sectionTotalPoints > 0 ? Math.round((sectionEarnedPoints / sectionTotalPoints) * 100) : 0;
                const sectionCorrect = sectionQuestions.filter(item => item.isCorrect).length;
                const sectionTotal = sectionQuestions.length;
                const successRate = sectionTotal > 0 ? Math.round((sectionCorrect / sectionTotal) * 100) : 0;

                const incorrectQuestions = sectionQuestions.filter(item => !item.isCorrect).map(item => ({
                    questionId: item.question.id, questionText: item.question.questionText?.substring(0, 100) || 'Question',
                    correctAnswer: item.question.correctAnswer, userAnswer: item.userAnswer?.answer || null,
                    explanation: item.question.explanation || null, points: item.question.points || 0
                }));

                incorrectQuestionsBySection[section] = incorrectQuestions;

                const sectionTimes: number[] = [];
                sectionQuestions.forEach(item => {
                    const userAnswer = attempt.questions.find(a => a.questionId === item.question.id);
                    if (userAnswer?.timeSpent) {
                        sectionTimes.push(userAnswer.timeSpent);
                        timeByQuestion.push({
                            questionId: item.question.id, questionText: item.question.questionText?.substring(0, 80) || 'Question',
                            timeSpent: userAnswer.timeSpent, isCorrect: item.isCorrect
                        });
                    }
                });

                // Calculate average time: use actual per-question times if available, otherwise estimate from total test time
                let avgTimePerSection: number;
                if (sectionTimes.length > 0) {
                    avgTimePerSection = Math.round(sectionTimes.reduce((sum, t) => sum + t, 0) / sectionTimes.length);
                } else if (attempt.timeSpent && totalQuestions > 0) {
                    // Estimate: distribute total time proportionally by number of questions in section
                    avgTimePerSection = Math.round(attempt.timeSpent / totalQuestions);
                } else {
                    avgTimePerSection = 0;
                }
                timeBySection[section] = sectionTimes;

                sectionScores[section] = {
                    score: sectionScore, correct: sectionCorrect, total: sectionTotal, totalPoints: sectionTotalPoints,
                    earnedPoints: sectionEarnedPoints, successRate: successRate, averageTime: avgTimePerSection, incorrectCount: incorrectQuestions.length
                };
            });

            const strengths = Object.keys(sectionScores).filter(s => sectionScores[s].score >= 70).map(s => ({ section: s, ...sectionScores[s] }));
            const weaknesses = Object.keys(sectionScores).filter(s => sectionScores[s].score < 50).map(s => ({ section: s, ...sectionScores[s] }));
            const slowQuestions = timeByQuestion.filter(q => q.timeSpent > averageTimePerQuestion * 2).sort((a, b) => b.timeSpent - a.timeSpent).slice(0, 5);

            const recommendations: string[] = [];
            if (weaknesses.length > 0) {
                const weakestSection = weaknesses.sort((a, b) => a.score - b.score)[0];
                let rec1 = `Concentrez-vous sur "${weakestSection.section}" (${weakestSection.score}%). `;
                recommendations.push(rec1 + `Pratiquez davantage ce type de questions pour améliorer votre score.`);
            }

            if (overallScore < 60) {
                recommendations.push(`Votre score global est de ${overallScore}%. Revoyez les bases fondamentales et pratiquez régulièrement.`);
            } else if (overallScore >= 80) {
                recommendations.push(`Excellent travail ! Votre score de ${overallScore}% montre une bonne maîtrise.`);
            } else {
                recommendations.push(`Bon score de ${overallScore}%. Identifiez vos points faibles et concentrez-vous sur leur amélioration.`);
            }

            if (averageTimePerQuestion > 120) {
                recommendations.push(`Gestion du temps : Vous avez pris en moyenne ${Math.round(averageTimePerQuestion / 60)} minutes par question.`);
            }

            const questionsByType: Record<string, any[]> = {};
            attempt.test.questions.forEach(question => {
                const type = question.type || 'Autre';
                if (!questionsByType[type]) questionsByType[type] = [];
                const userAnswer = attempt.questions.find(a => a.questionId === question.id);
                questionsByType[type].push({ isCorrect: userAnswer?.isCorrect || false });
            });

            const typeSuccessRates: Record<string, number> = {};
            Object.keys(questionsByType).forEach(type => {
                const typeQuestions = questionsByType[type];
                const typeCorrect = typeQuestions.filter(q => q.isCorrect).length;
                typeSuccessRates[type] = typeQuestions.length > 0 ? Math.round((typeCorrect / typeQuestions.length) * 100) : 0;
            });

            return {
                overallScore, totalQuestions, correctAnswers, totalPoints, earnedPoints, duration: attempt.timeSpent || 0,
                averageTimePerQuestion, sectionScores, strengths, weaknesses, recommendations: recommendations.slice(0, 3),
                typeSuccessRates, completedAt: attempt.completedAt?.toISOString() || '',
                incorrectQuestionsBySection, timeBySection, timeByQuestion, slowQuestions
            };
        } catch (error) {
            logger.error('Failed to get test analysis', { attemptId, userId, error });
            throw error;
        }
    }
}
