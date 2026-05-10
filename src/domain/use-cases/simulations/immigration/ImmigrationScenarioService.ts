import { logger } from '@shared/utils/logger';
const geminiApiManager = require('@shared/utils/geminiApiManager').default || require('@shared/utils/geminiApiManager');

export class ImmigrationScenarioService {
    public static getAvailableScenarios() {
        return {
            'canada': {
                name: 'Canada',
                types: {
                    'skilled_worker': { name: 'Travailleur qualifié', description: 'Programme des travailleurs qualifiés du Québec', duration: 45, questions: 15 },
                    'student': { name: 'Étudiant international', description: 'Demande de permis d\'études', duration: 30, questions: 12 },
                    'family_reunification': { name: 'Réunification familiale', description: 'Parrainage de membre de famille', duration: 35, questions: 10 }
                }
            },
            'france': {
                name: 'France',
                types: {
                    'work_permit': { name: 'Permis de travail', description: 'Demande d\'autorisation de travail', duration: 40, questions: 14 },
                    'student': { name: 'Visa étudiant', description: 'Demande de visa long séjour étudiant', duration: 30, questions: 12 },
                    'family': { name: 'Regroupement familial', description: 'Procédure de regroupement familial', duration: 35, questions: 11 }
                }
            },
            'belgium': {
                name: 'Belgique',
                types: {
                    'work': { name: 'Permis de travail', description: 'Demande de permis de travail', duration: 35, questions: 13 },
                    'student': { name: 'Visa étudiant', description: 'Demande de visa étudiant', duration: 25, questions: 10 }
                }
            }
        };
    }

    public static async generateInterviewQuestions(country: string, immigrationType: string, level: string, personalInfo: any) {
        try {
            const response = await geminiApiManager.makeRequest(async (model: any) => {
                const prompt = `Génère des questions d'entretien d'immigration pour: Pays: ${country}, Type: ${immigrationType}, Niveau français: ${level}, Informations personnelles: ${JSON.stringify(personalInfo || {})}... (progressive realist immigration interview questions)`;
                const result = await model.generateContent(prompt);
                const text = (await result.response).text();
                const jsonMatch = text.match(/\{[\s\S]*\}/);
                return jsonMatch ? JSON.parse(jsonMatch[0]).questions : null;
            });
            return response || this.getDefaultQuestions(country, immigrationType);
        } catch (error) {
            logger.error('Failed to generate immigration questions', { country, immigrationType, error });
            return this.getDefaultQuestions(country, immigrationType);
        }
    }

    public static generateWelcomeMessage(country: string, immigrationType: string, level: string) {
        const messages: Record<string, string> = {
            'canada': `Bienvenue à votre simulation d'entretien pour le Canada. Nous allons évaluer votre projet de migration en tant que ${immigrationType}.`,
            'france': `Bienvenue à votre simulation d'entretien pour la France. Cet entretien concerne votre demande de ${immigrationType}.`,
            'belgium': `Bienvenue à votre simulation d'entretien pour la Belgique. Nous allons discuter de votre dossier de ${immigrationType}.`
        };
        return messages[country?.toLowerCase()] || `Bienvenue à votre simulation d'entretien d'immigration pour ${country}.`;
    }

    public static getDefaultQuestions(country: string, immigrationType: string) {
        return [
            { id: 'default_q1', category: 'personal_info', question: 'Bonjour, pouvez-vous vous présenter et me dire votre nom complet?', expectedElements: ['nom', 'prénom', 'politesse'], difficulty: 'easy', points: 5 },
            { id: 'default_q2', category: 'motivation', question: `Pourquoi souhaitez-vous immigrer au ${country}?`, expectedElements: ['motivation', 'projets', 'connaissance du pays'], difficulty: 'medium', points: 10 }
        ];
    }
}
