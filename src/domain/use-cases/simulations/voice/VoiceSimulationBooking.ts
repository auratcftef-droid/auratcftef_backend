import { prisma } from '@infrastructure/prisma/connection';
import vapiService from '../../VapiService';
import { Language } from '../../I18nService';
import { VoiceSimulationEmail } from './VoiceSimulationEmail';
import { VoiceSessionManager } from './VoiceSessionManager';

export interface BookingRequest {
    userId: string;
    bookingType: 'MANUAL' | 'AUTO';
    preferredDates?: Date[];
    voicePreference?: string;
}

export class VoiceSimulationBooking {
    public static async bookSimulation(request: BookingRequest, language: Language = 'fr'): Promise<any> {
        try {
            const { checkSimulationLimit } = await import('../../SimulationLimitService');
            const limitCheck = await checkSimulationLimit(request.userId);

            if (!limitCheck.canCreate) {
                throw new Error(
                    language === 'fr'
                        ? limitCheck.error || `Vous avez atteint votre limite de simulations (${limitCheck.maxSimulations}). Veuillez attendre le prochain cycle de facturation.`
                        : limitCheck.error || `You have reached your simulation limit (${limitCheck.maxSimulations}). Please wait for the next billing cycle.`
                );
            }

            let assignedDate: Date;
            if (request.bookingType === 'MANUAL' && request.preferredDates && request.preferredDates.length > 0) {
                assignedDate = new Date(request.preferredDates[0]);
            } else {
                assignedDate = new Date();
            }

            const booking = await prisma.simulationBooking.create({
                data: {
                    userId: request.userId,
                    bookingType: request.bookingType || 'AUTO',
                    preferredDates: request.preferredDates || [],
                    assignedDate
                }
            });

            let voicePreference = request.voicePreference;
            if (!voicePreference) {
                const user = await prisma.user.findUnique({
                    where: { id: request.userId },
                    select: { preferences: true }
                });
                const preferences = (user?.preferences as any) || {};
                const savedVoicePreference = preferences?.voice?.voiceId;

                if (savedVoicePreference && vapiService.getVoiceOptions().some(v => v.id === savedVoicePreference)) {
                    voicePreference = savedVoicePreference;
                } else {
                    const availableVoices = vapiService.getVoiceOptions();
                    voicePreference = availableVoices[Math.floor(Math.random() * availableVoices.length)].id;
                }
            }

            const voiceType: 'MALE' | 'FEMALE' = voicePreference.toLowerCase().includes('male') ? 'MALE' : 'FEMALE';
            const questionsData = { voiceId: voicePreference };

            const simulation = await prisma.voiceSimulation.create({
                data: {
                    userId: request.userId,
                    scheduledDate: assignedDate,
                    voicePreference: voiceType,
                    questionsData: questionsData as any,
                    status: 'SCHEDULED',
                    duration: 300
                }
            });

            try {
                const user = await prisma.user.findUnique({
                    where: { id: simulation.userId },
                    select: { firstName: true, lastName: true, email: true }
                });
                if (user) {
                    VoiceSimulationEmail.sendBookingConfirmation({ ...simulation, user }).catch(err => {
                        console.error('Email sending failed:', err);
                    });
                }
            } catch (emailError) {
                console.warn('Email sending error:', emailError);
            }

            VoiceSessionManager.invalidateUserSimulationCache(request.userId);

            return {
                booking,
                simulation,
                message: 'Voice simulation booked successfully',
                voiceId: voicePreference
            };
        } catch (error: any) {
            if (error?.code === 'P2002') throw new Error('Une réservation existe déjà pour cette date et cette heure');
            throw error;
        }
    }

    public static async isSlotAvailable(date: Date): Promise<boolean> {
        const hourStart = new Date(date);
        hourStart.setMinutes(0, 0, 0);
        const hourEnd = new Date(hourStart);
        hourEnd.setHours(hourEnd.getHours() + 1);

        const existingCount = await prisma.voiceSimulation.count({
            where: {
                scheduledDate: { gte: hourStart, lt: hourEnd },
                status: { in: ['SCHEDULED', 'ACTIVE'] }
            }
        });

        return existingCount < 10;
    }

    public static async getNextAvailableSlot(): Promise<Date> {
        const now = new Date();
        const tomorrow = new Date(now);
        tomorrow.setDate(tomorrow.getDate() + 1);
        tomorrow.setHours(9, 0, 0, 0);

        const maxDate = new Date(now);
        maxDate.setDate(maxDate.getDate() + 7);
        maxDate.setHours(17, 0, 0, 0);

        let candidateDate = new Date(tomorrow);
        while (candidateDate <= maxDate) {
            if (candidateDate.getDay() === 0 || candidateDate.getDay() === 6) {
                candidateDate.setDate(candidateDate.getDate() + 1);
                candidateDate.setHours(9, 0, 0, 0);
                continue;
            }

            if (await this.isSlotAvailable(candidateDate)) {
                return candidateDate;
            }

            candidateDate.setHours(candidateDate.getHours() + 1);
            if (candidateDate.getHours() >= 18) {
                candidateDate.setDate(candidateDate.getDate() + 1);
                candidateDate.setHours(9, 0, 0, 0);
            }
        }
        throw new Error('Aucun créneau disponible dans les 7 prochains jours.');
    }

    public static async findAvailableSlots(startDate: Date, endDate: Date): Promise<Date[]> {
        const availableSlots: Date[] = [];
        const currentDate = new Date(startDate);

        while (currentDate <= endDate) {
            if (currentDate.getDay() === 0 || currentDate.getDay() === 6) {
                currentDate.setDate(currentDate.getDate() + 1);
                currentDate.setHours(9, 0, 0, 0);
                continue;
            }

            for (let hour = 9; hour < 18; hour++) {
                const slotTime = new Date(currentDate);
                slotTime.setHours(hour, 0, 0, 0);
                if (await this.isSlotAvailable(slotTime)) {
                    availableSlots.push(new Date(slotTime));
                }
            }
            currentDate.setDate(currentDate.getDate() + 1);
            currentDate.setHours(9, 0, 0, 0);
        }
        return availableSlots;
    }
}
