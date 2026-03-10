import { prisma } from '@infrastructure/prisma/connection';

export class VoiceSimulationHistory {
    public static async getSimulation(simulationId: string, userId: string): Promise<any> {
        try {
            if (!userId) throw new Error('User ID is required to access simulation');

            const simulationExists = await prisma.voiceSimulation.findUnique({
                where: { id: simulationId },
                select: { id: true, userId: true }
            });

            if (!simulationExists) throw new Error('Simulation not found');
            if (simulationExists.userId !== userId) throw new Error('Access denied: This simulation belongs to a different user');

            const simulation = await prisma.voiceSimulation.findFirst({
                where: { id: simulationId, userId: userId },
                include: {
                    aiFeedbacks: {
                        orderBy: { createdAt: 'desc' },
                        select: {
                            id: true,
                            aiScore: true,
                            aiConfidence: true,
                            overallFeedback: true,
                            strengths: true,
                            weaknesses: true,
                            recommendations: true,
                            status: true,
                            createdAt: true,
                            humanScore: true,
                            humanFeedback: true
                        }
                    }
                }
            });

            if (!simulation) throw new Error('Simulation not found or access denied');
            return simulation;
        } catch (error) {
            console.error('Error getting simulation:', error);
            throw error;
        }
    }

    public static async getUserSimulations(userId: string): Promise<any> {
        try {
            const simulations = await prisma.voiceSimulation.findMany({
                where: { userId },
                orderBy: { scheduledDate: 'desc' },
                select: {
                    id: true,
                    userId: true,
                    scheduledDate: true,
                    voicePreference: true,
                    status: true,
                    duration: true,
                    createdAt: true,
                    updatedAt: true,
                    overallScore: true,
                    fluencyScore: true,
                    grammarScore: true,
                    vocabularyScore: true,
                    pronunciationScore: true,
                    coherenceScore: true,
                    tensesScore: true,
                    feedback: true,
                    detectedTenses: true,
                    tenseErrors: true,
                    aiFeedbacks: {
                        orderBy: { createdAt: 'desc' },
                        take: 1,
                        select: { id: true, aiScore: true, status: true, createdAt: true }
                    }
                }
            });

            simulations.sort((a, b) => {
                const dateA = a.scheduledDate ? new Date(a.scheduledDate).getTime() : 0;
                const dateB = b.scheduledDate ? new Date(b.scheduledDate).getTime() : 0;
                if (dateA !== dateB) return dateB - dateA;
                return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
            });

            const bookings = await prisma.simulationBooking.findMany({
                where: { userId },
                orderBy: { createdAt: 'desc' }
            });

            return {
                simulations,
                bookings,
                monthlyCount: await this.getMonthlySimulationCount(userId)
            };
        } catch (error) {
            console.error('❌ Error getting user simulations:', error);
            throw error;
        }
    }

    public static async getMonthlySimulationCount(userId: string): Promise<number> {
        try {
            const currentMonth = new Date();
            currentMonth.setDate(1);
            currentMonth.setHours(0, 0, 0, 0);

            // OPTIMIZED: Single aggregated JOIN query — replaces the previous N+1 loop
            // that fired one DB query per simulation. O(1) instead of O(N).
            const count = await prisma.aIFeedback.count({
                where: {
                    voiceSimulation: {
                        userId,
                        status: 'COMPLETED',
                        createdAt: { gte: currentMonth }
                    }
                }
            });

            return count;
        } catch (error) {
            console.error(`Error getting monthly voice simulation count`, { error, userId });
            throw error;
        }
    }
}
