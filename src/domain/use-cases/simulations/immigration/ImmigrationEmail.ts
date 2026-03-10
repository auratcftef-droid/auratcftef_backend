import { prisma } from '@infrastructure/prisma/connection';
const { EmailService } = require('../../EmailService');
const TemporaryTokenService = require('../../TemporaryTokenService').default;

export class ImmigrationEmail {
    public static async sendBookingConfirmation(session: any) {
        try {
            const user = await prisma.user.findUnique({
                where: { id: session.userId },
                select: { firstName: true, email: true }
            });

            if (user) {
                const token = await TemporaryTokenService.generateToken(session.userId, session.id, 'immigration', 48);
                const simulationUrl = `${process.env.FRONTEND_URL || 'http://localhost:3000'}/immigration-simulations/${session.id}?token=${token}`;

                await EmailService.sendImmigrationSimulationConfirmationEmail({
                    to: user.email,
                    firstName: user.firstName,
                    country: session.country,
                    immigrationType: session.immigrationType,
                    scheduledDate: session.scheduledDate,
                    accessUrl: simulationUrl,
                    simulationId: session.id
                });
            }
        } catch (error) {
            console.error('Failed to send immigration booking confirmation email', error);
        }
    }

    public static async sendCancellationEmail(simulation: any, language: string) {
        try {
            const user = await prisma.user.findUnique({
                where: { id: simulation.userId },
                select: { firstName: true, email: true }
            });
            if (user) {
                const typeNames: any = {
                    'skilled_worker': 'Travailleur qualifié',
                    'student': 'Étudiant international',
                    'family_reunification': 'Réunification familiale',
                    'work_permit': 'Permis de travail',
                    'work': 'Travail',
                    'family': 'Regroupement familial'
                };
                await EmailService.sendImmigrationSimulationCancellationEmail({
                    firstName: user.firstName,
                    email: user.email,
                    country: simulation.country || 'CANADA',
                    immigrationType: typeNames[simulation.immigrationType] || simulation.immigrationType || 'Non spécifié',
                    scheduledDate: simulation.scheduledDate ? new Date(simulation.scheduledDate) : null,
                    simulationId: simulation.id
                });
            }
        } catch (e) { }
    }

    public static async sendReschedulingEmail(simulation: any, language: string) {
        try {
            const user = await prisma.user.findUnique({
                where: { id: simulation.userId },
                select: { firstName: true, lastName: true, email: true }
            });
            if (user) {
                const token = await TemporaryTokenService.generateToken(simulation.userId, simulation.id, 'immigration', 24);
                const simulationUrl = `${process.env.FRONTEND_URL || 'http://localhost:3000'}/immigration-simulations/${simulation.id}?token=${token}`;
                await EmailService.sendImmigrationSimulationReschedulingEmail({
                    to: user.email,
                    firstName: user.firstName || '',
                    lastName: user.lastName || '',
                    country: simulation.country,
                    immigrationType: simulation.immigrationType,
                    scheduledDate: simulation.scheduledDate,
                    duration: `${Math.floor((simulation.duration || 300) / 60)} minutes`,
                    simulationId: simulation.id,
                    accessUrl: simulationUrl
                });
            }
        } catch (e) { }
    }
}
