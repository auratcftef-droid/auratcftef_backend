import { prisma } from '@infrastructure/prisma/connection';
import { logger } from '@shared/utils/logger';

export class ImmigrationHistory {
    public static async getUserSimulations(userId: string) {
        try {
            const simulations = await prisma.immigrationSimulation.findMany({
                where: { userId },
                orderBy: [{ createdAt: 'desc' }] // scheduledDate sort: restore after prisma db push on server
            });

            const now = new Date();
            const immigrationTypeMap: any = {
                'skilled_worker': 'Travailleur qualifié', 'student': 'Étudiant', 'family_reunification': 'Réunification familiale',
                'work_permit': 'Permis de travail', 'work': 'Travail', 'family': 'Regroupement familial'
            };

            return simulations.map((sim: any) => {
                let personalInfo = {};
                try { personalInfo = typeof sim.personalInfo === 'string' ? JSON.parse(sim.personalInfo) : (sim.personalInfo || {}); } catch (e) { }

                const scheduledDate = sim.scheduledDate ? new Date(sim.scheduledDate) : null;
                let displayStatus = sim.status;
                if (scheduledDate) {
                    if (sim.status === 'SCHEDULED' && scheduledDate < now) displayStatus = 'EXPIRED';
                    else if (sim.status === 'EXPIRED' && scheduledDate >= now) displayStatus = 'SCHEDULED';
                }

                const questionsData = (personalInfo as any).questionsData || null;
                const normalizedType = sim.immigrationType || questionsData?.topic || null;
                const voicePref = sim.voicePreference || (personalInfo as any).voicePreference || questionsData?.voiceId || null;

                return {
                    id: sim.id, country: sim.country, immigrationType: normalizedType, category: normalizedType,
                    displayImmigrationType: immigrationTypeMap[normalizedType] || normalizedType,
                    status: displayStatus, originalStatus: sim.status, score: sim.finalScore,
                    duration: sim.duration || 300, createdAt: sim.createdAt,
                    scheduledDate: scheduledDate ? scheduledDate.toISOString() : null,
                    completedAt: sim.completedAt, voicePreference: voicePref, questionsData, personalInfo
                };
            });
        } catch (error) {
            logger.error('Failed to get user immigration simulations', { userId, error });
            throw error;
        }
    }

    public static async getSession(sessionId: string, userId: string) {
        try {
            const session = await prisma.immigrationSimulation.findFirst({ where: { id: sessionId, userId } }) as any;
            if (!session) throw new Error('Immigration session not found');

            let personalInfoParsed: any = {};
            try { personalInfoParsed = typeof session.personalInfo === 'string' ? JSON.parse(session.personalInfo) : (session.personalInfo || {}); } catch (e) { }

            return {
                ...session,
                scheduledDate: session.scheduledDate ? new Date(session.scheduledDate) : (personalInfoParsed.scheduledDate ? new Date(personalInfoParsed.scheduledDate) : null),
                voicePreference: session.voicePreference || personalInfoParsed.voicePreference || null,
                bookingType: personalInfoParsed.bookingType || null,
                questionsData: personalInfoParsed.questionsData || null,
                personalInfoParsed
            };
        } catch (error) {
            logger.error('Failed to get immigration session', { sessionId, userId, error });
            throw error;
        }
    }

    public static async getMonthlySimulationCount(userId: string) {
        try {
            const currentMonth = new Date();
            currentMonth.setDate(1);
            currentMonth.setHours(0, 0, 0, 0);
            return await prisma.immigrationSimulation.count({
                where: { userId, status: 'COMPLETED', createdAt: { gte: currentMonth } }
            });
        } catch (error) {
            console.error('Error getting monthly simulation count:', error);
            throw error;
        }
    }
}
