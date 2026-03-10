import { prisma } from '@infrastructure/prisma/connection';
import { logger } from '@shared/utils/logger';
import I18nService, { Language } from '../I18nService';

export abstract class BaseSimulationService {
    protected abstract get delegate(): any;
    protected abstract get simulationType(): 'voice' | 'immigration';

    protected abstract sendCancellationEmail(simulation: any, language: Language): Promise<void>;
    protected abstract sendReschedulingEmail(simulation: any, language: Language): Promise<void>;
    protected abstract isSlotAvailable(date: Date): Promise<boolean>;
    protected abstract invalidateCache(userId: string): void;

    async cancelSimulation(simulationId: string, userId: string, language: Language = 'fr'): Promise<any> {
        try {
            const cleanSimulationId = simulationId?.trim();
            const cleanUserId = userId?.trim();

            let simulation = await this.delegate.findFirst({
                where: { id: cleanSimulationId, userId: cleanUserId }
            });

            if (!simulation) {
                simulation = await this.delegate.findFirst({
                    where: { id: simulationId, userId }
                });
            }

            if (!simulation) {
                throw new Error(
                    language === 'fr'
                        ? `Simulation d'${this.simulationType === 'voice' ? 'oral' : 'immigration'} introuvable`
                        : `${this.simulationType === 'voice' ? 'Voice' : 'Immigration'} simulation not found`
                );
            }

            if (simulation.status === 'COMPLETED' || simulation.status === 'CANCELLED') {
                throw new Error(
                    language === 'fr'
                        ? 'Cette simulation ne peut pas être annulée'
                        : 'This simulation cannot be cancelled'
                );
            }

            const updatedSimulation = await this.delegate.update({
                where: { id: simulation.id },
                data: { status: 'CANCELLED', updatedAt: new Date() }
            });

            this.sendCancellationEmail(simulation, language).catch(error => {
                logger.error(`Error sending cancellation email for ${this.simulationType} simulation`, { error, simulationId });
            });

            this.invalidateCache(userId);

            return updatedSimulation;
        } catch (error) {
            logger.error(`Error cancelling ${this.simulationType} simulation`, { error, simulationId, userId });
            throw error;
        }
    }

    async rescheduleSimulation(
        simulationId: string,
        userId: string,
        newDate: Date,
        voicePreference?: string,
        language: Language = 'fr'
    ): Promise<any> {
        try {
            const cleanSimulationId = simulationId?.trim();
            const cleanUserId = userId?.trim();

            let simulation = await this.delegate.findFirst({
                where: { id: cleanSimulationId, userId: cleanUserId }
            });

            if (!simulation) {
                simulation = await this.delegate.findFirst({
                    where: { id: simulationId, userId }
                });
            }

            if (!simulation) {
                throw new Error(
                    language === 'fr'
                        ? `Simulation d'${this.simulationType === 'voice' ? 'oral' : 'immigration'} introuvable`
                        : `${this.simulationType === 'voice' ? 'Voice' : 'Immigration'} simulation not found`
                );
            }

            if (simulation.status === 'COMPLETED' || simulation.status === 'CANCELLED') {
                throw new Error(
                    language === 'fr'
                        ? 'Cette simulation ne peut pas être reprogrammée'
                        : 'This simulation cannot be rescheduled'
                );
            }

            if (this.simulationType === 'voice') {
                const isAvailable = await this.isSlotAvailable(newDate);
                if (!isAvailable) {
                    throw new Error(
                        language === 'fr'
                            ? "Ce créneau n'est pas disponible"
                            : 'This time slot is not available'
                    );
                }
            }

            const updateData: any = {
                scheduledDate: newDate,
                updatedAt: new Date()
            };

            if (simulation.status === 'EXPIRED') {
                updateData.status = 'SCHEDULED';
            }

            if (voicePreference) {
                if (this.simulationType === 'voice') {
                    updateData.voicePreference = voicePreference.toLowerCase().includes('male') ? 'MALE' : 'FEMALE';
                    const existingQuestionsData = (simulation.questionsData as any) || {};
                    updateData.questionsData = { ...existingQuestionsData, voiceId: voicePreference };
                } else {
                    updateData.voicePreference = voicePreference;
                }
            }

            const updatedSimulation = await this.delegate.update({
                where: { id: simulation.id },
                data: updateData
            });

            this.sendReschedulingEmail(updatedSimulation, language).catch(error => {
                logger.error(`Error sending rescheduling email for ${this.simulationType} simulation`, { error, simulationId });
            });

            this.invalidateCache(userId);

            return updatedSimulation;
        } catch (error) {
            logger.error(`Error rescheduling ${this.simulationType} simulation`, { error, simulationId, userId });
            throw error;
        }
    }

    async getMonthlySimulationCount(userId: string): Promise<number> {
        try {
            const currentMonth = new Date();
            currentMonth.setDate(1);
            currentMonth.setHours(0, 0, 0, 0);

            if (this.simulationType === 'immigration') {
                return await this.delegate.count({
                    where: { userId, status: 'COMPLETED', createdAt: { gte: currentMonth } }
                });
            }

            const completions = await this.delegate.findMany({
                where: { userId, status: 'COMPLETED', createdAt: { gte: currentMonth } },
                select: { id: true }
            });

            if (completions.length === 0) return 0;

            let validCount = 0;
            for (const sim of completions) {
                const feedback = await prisma.aIFeedback.findFirst({
                    where: { voiceSimulationId: sim.id }
                });
                if (feedback) validCount++;
            }
            return validCount;
        } catch (error) {
            logger.error(`Error getting monthly ${this.simulationType} simulation count`, { error, userId });
            throw error;
        }
    }

    async markExpiredSessions(): Promise<{ scheduled: number; active: number }> {
        try {
            const now = new Date();

            const scheduledExpiredCount = await this.delegate.updateMany({
                where: { status: 'SCHEDULED', scheduledDate: { lt: now } },
                data: { status: 'EXPIRED' }
            });

            const activeExpiredCount = await this.delegate.updateMany({
                where: { status: 'ACTIVE', scheduledDate: { lt: new Date(Date.now() - 30 * 60 * 1000) } },
                data: { status: 'EXPIRED' }
            });

            return {
                scheduled: scheduledExpiredCount.count,
                active: activeExpiredCount.count
            };
        } catch (error) {
            logger.error(`Error marking expired ${this.simulationType} sessions`, { error });
            throw error;
        }
    }
}
