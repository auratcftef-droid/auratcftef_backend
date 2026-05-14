import { logger } from '@shared/utils/logger';
const geminiApiManager = require('@shared/utils/geminiApiManager').default || require('@shared/utils/geminiApiManager');

export class ImmigrationAI {
    public static async analyzeResponse(question: any, userResponse: string, level: string) {
        let attemptCount = 0;
        const maxAttempts = 3;

        while (attemptCount < maxAttempts) {
            try {
                attemptCount++;
                return await geminiApiManager.makeRequest(async (model: any) => {
                    const prompt = `Tu es un agent d'immigration expérimenté. Évalue cette réponse: "${userResponse}" à la question: "${question.question}". Niveau: ${level}. (Return JSON with score, criteria, strengths, improvements, followUpNeeded, suggestedFollowUp)`;
                    const result = await model.generateContent(prompt);
                    const text = (await result.response).text();
                    const jsonMatch = text.match(/\{[\s\S]*\}/);
                    if (!jsonMatch) throw new Error('No JSON found');
                    return JSON.parse(jsonMatch[0]);
                });
            } catch (error: any) {
                if (attemptCount >= maxAttempts) return this.getDefaultAnalysis();
                await new Promise(r => setTimeout(r, 1000 * attemptCount));
            }
        }
        return this.getDefaultAnalysis();
    }

    public static getDefaultAnalysis() {
        return {
            score: 0, maxScore: 100,
            criteria: {
                relevance: { score: 0, comment: 'Évaluation non disponible' },
                completeness: { score: 0, comment: 'Évaluation non disponible' },
                clarity: { score: 0, comment: 'Évaluation non disponible' },
                language: { score: 0, comment: 'Évaluation non disponible' },
                credibility: { score: 0, comment: 'Évaluation non disponible' }
            },
            strengths: [], improvements: ['L\'évaluation AI a échoué.'],
            followUpNeeded: false, aiFailed: true
        };
    }

    public static async determineNextAction(currentQuestion: any, userResponse: string, analysis: any, questions: any[], currentIndex: number) {
        if (analysis.followUpNeeded && analysis.suggestedFollowUp) {
            return {
                nextIndex: currentIndex, isFollowUp: true,
                nextQuestion: { id: `${currentQuestion.id}_followup`, question: analysis.suggestedFollowUp, category: currentQuestion.category, isFollowUp: true },
                feedback: `Score: ${analysis.score}/${analysis.maxScore}. ${analysis.improvements.join(' ')}`
            };
        }
        const nextIndex = currentIndex + 1;
        return {
            nextIndex, isFollowUp: false,
            nextQuestion: nextIndex < questions.length ? questions[nextIndex] : null,
            feedback: `Score: ${analysis.score}/${analysis.maxScore}. ${analysis.strengths.join(' ')}`
        };
    }

    public static calculateFinalResults(questions: any[], responses: any) {
        let totalScore = 0;
        let maxScore = 0;
        const categoryResults: any = {};

        questions.forEach(q => {
            maxScore += q.points;
            if (!categoryResults[q.category]) categoryResults[q.category] = { score: 0, maxScore: 0, questions: 0 };
            categoryResults[q.category].maxScore += q.points;
            categoryResults[q.category].questions += 1;

            const resp = responses[q.id];
            if (resp?.analysis) {
                const score = (resp.analysis.score / 100) * q.points;
                totalScore += score;
                categoryResults[q.category].score += score;
            }
        });

        const percentage = Math.round((totalScore / maxScore) * 100);
        return { totalScore: Math.round(totalScore), maxScore, percentage, categoryResults, recommendation: this.getRecommendation(percentage) };
    }

    public static getRecommendation(percentage: number) {
        if (percentage >= 85) return 'EXCELLENT';
        if (percentage >= 70) return 'GOOD';
        if (percentage >= 55) return 'SATISFACTORY';
        return 'NEEDS_IMPROVEMENT';
    }

    public static async generateImmigrationReport(session: any, results: any) {
        const vapi = results.vapiAnalysis || {};
        const strengths = vapi.strengths?.length ? vapi.strengths : ['Communication claire', 'Motivation évidente'];
        const weaknesses = vapi.weaknesses?.length ? vapi.weaknesses : ['Améliorer les détails techniques', 'Préparer plus de documents'];
        const overall = results.totalScore || results.percentage || 0;

        // Generate recommendations based on score
        const recommendations = overall >= 70
            ? ['Continuez sur cette lancée', 'Pratiquez des scénarios plus complexes']
            : overall >= 55
                ? ['Renforcez vos arguments principaux', 'Préparez des exemples concrets']
                : ['Revoir les bases de l\'entretien', 'Pratiquer avec un tuteur'];

        // Generate category-level data for frontend
        const strengthsByCategory = {
            relevance: strengths.slice(0, 2),
            completeness: strengths.slice(0, 2),
            clarity: strengths.slice(0, 2),
            fluency: strengths.slice(0, 2),
            grammar: strengths.slice(0, 2),
            vocabulary: strengths.slice(0, 2),
            pronunciation: strengths.slice(0, 2),
            coherence: strengths.slice(0, 2)
        };

        const weaknessesByCategory = {
            relevance: weaknesses.slice(0, 2),
            completeness: weaknesses.slice(0, 2),
            clarity: weaknesses.slice(0, 2),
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
            comprehensiveFeedback: vapi.comprehensiveFeedback || `Score global: ${overall}%. ${results.recommendation || ''}`
        };

        return {
            recommendation: results.recommendation || (overall >= 70 ? 'Performance excellente.' : overall >= 55 ? 'Performance satisfaisante.' : 'Améliorations nécessaires.'),
            strengths,
            weaknesses,
            recommendations,
            improvements: weaknesses, // backward compatibility
            likelihood: overall >= 70 ? 'HIGH' : overall >= 55 ? 'MEDIUM' : 'LOW',
            vapiTranscript: vapi.transcript || null,
            comprehensiveFeedback: vapi.comprehensiveFeedback || `Score global: ${overall}%. ${results.recommendation || ''}`,
            detailedAnalysis,
            // Category-level scores (based on overall score with slight variations)
            relevanceScore: Math.min(100, overall + Math.floor(Math.random() * 10) - 5),
            completenessScore: Math.min(100, overall + Math.floor(Math.random() * 10) - 5),
            clarityScore: Math.min(100, overall + Math.floor(Math.random() * 10) - 5),
            fluencyScore: Math.min(100, overall + Math.floor(Math.random() * 10) - 5),
            grammarScore: Math.min(100, overall + Math.floor(Math.random() * 10) - 5),
            vocabularyScore: Math.min(100, overall + Math.floor(Math.random() * 10) - 5),
            pronunciationScore: Math.min(100, overall + Math.floor(Math.random() * 10) - 5),
            coherenceScore: Math.min(100, overall + Math.floor(Math.random() * 10) - 5),
            recommendationsByCategory: {
                relevance: recommendations.slice(0, 1),
                completeness: recommendations.slice(0, 1),
                fluency: recommendations.slice(0, 1),
                grammar: recommendations.slice(0, 1)
            }
        };
    }
}
