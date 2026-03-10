import { BaseTemplate } from './BaseTemplate';
import { EmailOptions } from '../providers/BrevoProvider';

export class NotificationTemplates {
    /**
     * Subscription Expiration Warning
     */
    static async getSubscriptionExpirationWarning(data: { firstName: string, email: string, daysRemaining: number, planName?: string }): Promise<EmailOptions> {
        const greeting = `Bonjour ${data.firstName},`;
        const planText = data.planName ? ` de votre abonnement ${data.planName}` : ' de votre abonnement';
        const content = `
      <p>Votre abonnement à AURA Learning expire dans <strong>${data.daysRemaining} jour${data.daysRemaining > 1 ? 's' : ''}</strong>.</p>
      <p>Pour continuer à profiter de tous nos cours et simulations d'examens sans interruption, pensez à renouveler votre abonnement dès maintenant.</p>
    `;

        const htmlContent = BaseTemplate.generateEmailContent(
            'Expiration prochaine de votre abonnement',
            greeting,
            content,
            'Renouveler mon abonnement',
            `${process.env.FRONTEND_URL || 'https://learn.aura.ca'}/dashboard/subscription`
        );

        const fullHtml = await BaseTemplate.wrapEmailWithProfessionalDesign(htmlContent);

        return {
            to: data.email,
            subject: `Votre abonnement expire dans ${data.daysRemaining} jour${data.daysRemaining > 1 ? 's' : ''}`,
            html: fullHtml
        };
    }

    /**
     * Course Enrollment Confirmation
     */
    static async getCourseEnrollmentEmail(data: { firstName: string, email: string, courseName: string, courseUrl: string, instructorName: string }): Promise<EmailOptions> {
        const greeting = `Bonjour ${data.firstName},`;
        const content = `
      <p>Félicitations ! Vous êtes maintenant inscrit(e) au cours <strong>"${data.courseName}"</strong> dispensé par ${data.instructorName}.</p>
      <p>Vous pouvez accéder au contenu du cours, aux ressources et aux exercices dès maintenant depuis votre tableau de bord.</p>
    `;

        const checklist = [
            "Consultez le plan du cours",
            "Préparez vos questions pour les sessions en direct",
            "Complétez les premiers modules à votre rythme"
        ];

        const htmlContent = BaseTemplate.generateEmailContent(
            'Confirmation d\'inscription au cours',
            greeting,
            content,
            'Accéder au cours',
            data.courseUrl,
            checklist
        );

        const fullHtml = await BaseTemplate.wrapEmailWithProfessionalDesign(htmlContent);

        return {
            to: data.email,
            subject: `Inscription confirmée : ${data.courseName}`,
            html: fullHtml
        };
    }

    /**
     * Test Result Email
     */
    static async getTestResultEmail(data: { firstName: string, email: string, testName: string, score: number, totalQuestions: number, percentage: number, level: string, recommendations: string[] }): Promise<EmailOptions> {
        const greeting = `Bonjour ${data.firstName},`;

        // Determine color based on score percentage
        let scoreColor = '#ef4444'; // Red for < 50%
        if (data.percentage >= 80) scoreColor = '#22c55e'; // Green for >= 80%
        else if (data.percentage >= 50) scoreColor = '#f59e0b'; // Amber for 50-79%

        const content = `
      <p>Les résultats de votre test <strong>"${data.testName}"</strong> sont disponibles.</p>
      
      <div style="background-color: #f8fafc; border-radius: 8px; padding: 24px; margin: 24px 0; border: 1px solid #e2e8f0; text-align: center;">
        <div style="font-size: 14px; color: #64748b; font-weight: 500; text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 8px;">Votre Score</div>
        <div style="font-size: 48px; font-weight: 800; color: ${scoreColor}; line-height: 1;">${data.percentage}%</div>
        <div style="font-size: 16px; color: #334155; margin-top: 8px; font-weight: 500;">
          ${data.score} bonnes réponses sur ${data.totalQuestions}
        </div>
        <div style="background-color: white; border: 1px solid #e2e8f0; border-radius: 9999px; padding: 6px 16px; display: inline-block; margin-top: 16px; font-weight: 600; font-size: 14px; color: #0f172a;">
          Niveau estimé : ${data.level}
        </div>
      </div>
    `;

        const htmlContent = BaseTemplate.generateEmailContent(
            'Résultats de votre test',
            greeting,
            content,
            'Voir le détail des résultats',
            `${process.env.FRONTEND_URL || 'https://learn.aura.ca'}/dashboard/tests`
        );

        const fullHtml = await BaseTemplate.wrapEmailWithProfessionalDesign(htmlContent);

        return {
            to: data.email,
            subject: `Résultats : ${data.testName}`,
            html: fullHtml
        };
    }
}
