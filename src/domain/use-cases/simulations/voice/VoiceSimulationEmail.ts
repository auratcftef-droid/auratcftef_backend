import { prisma } from '@infrastructure/prisma/connection';
import { EmailService } from '../../EmailService';
import { Language } from '../../I18nService';
import vapiService from '../../VapiService';

export class VoiceSimulationEmail {
    public static async sendBookingConfirmation(simulation: any): Promise<void> {
        try {
            if (!simulation.user || !simulation.user.email) {
                throw new Error('User email is missing - cannot send confirmation email');
            }

            let simulationUrl: string | undefined;
            try {
                const { default: TemporaryTokenService } = await import('../../TemporaryTokenService');
                const scheduledDate = new Date(simulation.scheduledDate);
                const durationInSeconds = simulation.duration || 300;
                const estimatedEndTime = new Date(scheduledDate.getTime() + durationInSeconds * 1000);
                const now = new Date();
                const hoursUntilEstimatedEnd = Math.max(1, (estimatedEndTime.getTime() - now.getTime()) / (1000 * 60 * 60) + (2 / 60));

                const temporaryToken = await TemporaryTokenService.generateToken(
                    simulation.userId,
                    simulation.id,
                    'voice',
                    hoursUntilEstimatedEnd
                );

                simulationUrl = `${process.env.FRONTEND_URL || 'http://localhost:3000'}/simulation-vocale/${simulation.id}?token=${temporaryToken}`;
            } catch (tokenError: any) {
                simulationUrl = `${process.env.FRONTEND_URL || 'http://localhost:3000'}/simulation-vocale/${simulation.id}`;
            }

            let voiceDisplayName = simulation.voicePreference === 'MALE' ? 'Voix masculine' : 'Voix féminine';
            const questionsData = simulation.questionsData as any;
            if (questionsData?.voiceId) {
                const voice = vapiService.getVoiceById(questionsData.voiceId);
                if (voice) voiceDisplayName = voice.name;
            }

            const emailData = {
                firstName: simulation.user.firstName || 'Utilisateur',
                email: simulation.user.email,
                scheduledDate: new Date(simulation.scheduledDate),
                voicePreference: voiceDisplayName,
                duration: '5 minutes',
                simulationId: simulation.id,
                accessUrl: simulationUrl
            };

            await EmailService.sendVoiceSimulationBookingEmail(emailData);
        } catch (error: any) {
            console.error('❌ Error sending booking confirmation email:', error?.message);
        }
    }

    public static async sendResultsEmail(simulation: any): Promise<void> {
        try {
            const user = await prisma.user.findUnique({ where: { id: simulation.userId } });
            if (!user?.email) return;

            const resultsUrl = `${process.env.FRONTEND_URL || 'http://localhost:3000'}/dashboard/simulations-vocale/${simulation.id}`;

            const emailData: any = {
                firstName: user.firstName || 'Utilisateur',
                email: user.email,
                overallScore: simulation.overallScore || 0,
                fluencyScore: simulation.fluencyScore || 0,
                grammarScore: simulation.grammarScore || 0,
                vocabularyScore: simulation.vocabularyScore || 0,
                pronunciationScore: simulation.pronunciationScore || 0,
                coherenceScore: simulation.coherenceScore || 0,
                tensesScore: simulation.tensesScore || 0,
                feedback: simulation.feedback || '',
                simulationId: simulation.id,
                resultsUrl
            };

            await EmailService.sendVoiceSimulationResultsEmail(emailData);
        } catch (error: any) {
            console.error('❌ Error sending results email:', error?.message);
        }
    }

    public static async sendReminderEmail(simulation: any): Promise<void> {
        try {
            const user = await prisma.user.findUnique({ where: { id: simulation.userId } });
            if (!user?.email) return;

            const emailData: any = {
                userId: simulation.userId,
                firstName: user.firstName || 'Utilisateur',
                email: user.email,
                scheduledDate: new Date(simulation.scheduledDate),
                simulationId: simulation.id
            };

            await EmailService.sendVoiceSimulationReminderEmail(emailData);
        } catch (error: any) {
            console.error('❌ Error sending reminder email:', error?.message);
        }
    }

    public static async sendCancellationEmail(simulation: any, language: Language): Promise<void> {
        try {
            const user = await prisma.user.findUnique({ where: { id: simulation.userId } });
            if (!user?.email) return;

            const questionsData = simulation.questionsData as any;
            const voice = vapiService.getVoiceById(questionsData?.voiceId);
            const voiceName = voice?.name || (simulation.voicePreference === 'MALE' ? 'Henri (France)' : 'Denise (France)');

            await EmailService.sendVoiceSimulationCancellationEmail({
                email: user.email,
                firstName: user.firstName || 'Utilisateur',
                simulationId: simulation.id,
                scheduledDate: new Date(simulation.scheduledDate),
                language
            } as any);
        } catch (error: any) {
            console.error('❌ Error sending cancellation email:', error?.message);
        }
    }

    public static async sendReschedulingEmail(simulation: any, language: Language): Promise<void> {
        try {
            const user = await prisma.user.findUnique({ where: { id: simulation.userId } });
            if (!user?.email) return;

            const questionsData = simulation.questionsData as any;
            const voice = vapiService.getVoiceById(questionsData?.voiceId);
            const voiceName = voice?.name || (simulation.voicePreference === 'MALE' ? 'Henri (France)' : 'Denise (France)');

            await EmailService.sendVoiceSimulationReschedulingEmail({
                email: user.email,
                firstName: user.firstName || 'Utilisateur',
                simulationId: simulation.id,
                newScheduledDate: new Date(simulation.scheduledDate),
                language
            } as any);
        } catch (error: any) {
            console.error('❌ Error sending rescheduling email:', error?.message);
        }
    }
}
