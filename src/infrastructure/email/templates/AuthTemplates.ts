import { BaseTemplate } from './BaseTemplate';
import { EmailOptions } from '../providers/BrevoProvider';

export class AuthTemplates {
    /**
     * Welcome Email for new students
     */
    static async getWelcomeEmail(data: { firstName: string, lastName: string, email: string, loginUrl: string }): Promise<EmailOptions> {
        const greeting = `Bonjour ${data.firstName} ${data.lastName},`;
        const content = `
      <p>Bienvenue sur la plateforme AURA Learning ! Nous sommes ravis de vous compter parmi nos étudiants.</p>
      <p>Notre plateforme est conçue pour vous accompagner tout au long de votre parcours d'apprentissage, avec des cours interactifs, des simulations d'examens (TCF/TEF) et des outils de suivi personnalisés.</p>
      <p>Pour commencer, veuillez vous connecter à votre compte et compléter votre profil.</p>
    `;
        const checklist = [
            "Mettez à jour votre profil",
            "Découvrez nos cours disponibles",
            "Passez un test d'évaluation pour connaître votre niveau"
        ];

        const htmlContent = BaseTemplate.generateEmailContent(
            'Bienvenue sur AURA Learning',
            greeting,
            content,
            'Se connecter à mon compte',
            data.loginUrl,
            checklist
        );

        const fullHtml = await BaseTemplate.wrapEmailWithProfessionalDesign(htmlContent);

        return {
            to: data.email,
            subject: 'Bienvenue sur AURA Learning Platform',
            html: fullHtml
        };
    }

    /**
     * Password Reset Code Email
     */
    static async getPasswordResetEmail(data: { email: string, code: string, firstName?: string, lang?: 'fr' | 'en' }): Promise<EmailOptions> {
        const isFr = data.lang !== 'en';
        const title = isFr ? 'Réinitialisation de votre mot de passe' : 'Reset your password';
        const greeting = data.firstName
            ? (isFr ? `Bonjour ${data.firstName},` : `Hello ${data.firstName},`)
            : (isFr ? 'Bonjour,' : 'Hello,');

        const content = isFr
            ? `<p>Vous avez demandé la réinitialisation de votre mot de passe AURA Learning Platform.</p>
         <p>Voici votre code de vérification à 6 chiffres :</p>
         <div style="background-color: #f1f5f9; border-radius: 8px; padding: 20px; margin: 24px 0; text-align: center; border: 1px solid #e2e8f0;">
           <span style="font-family: monospace; font-size: 32px; font-weight: 700; letter-spacing: 8px; color: #0f172a;">${data.code}</span>
         </div>
         <p style="color: #64748b; font-size: 14px;">Ce code expirera dans 15 minutes. Si vous n'avez pas demandé cette réinitialisation, vous pouvez ignorer cet e-mail.</p>`
            : `<p>You have requested a password reset for your AURA Learning Platform account.</p>
         <p>Here is your 6-digit verification code:</p>
         <div style="background-color: #f1f5f9; border-radius: 8px; padding: 20px; margin: 24px 0; text-align: center; border: 1px solid #e2e8f0;">
           <span style="font-family: monospace; font-size: 32px; font-weight: 700; letter-spacing: 8px; color: #0f172a;">${data.code}</span>
         </div>
         <p style="color: #64748b; font-size: 14px;">This code will expire in 15 minutes. If you did not request this reset, you can safely ignore this email.</p>`;

        const htmlContent = BaseTemplate.generateEmailContent(title, greeting, content);
        const fullHtml = await BaseTemplate.wrapEmailWithProfessionalDesign(htmlContent);

        return {
            to: data.email,
            subject: isFr ? 'Code de réinitialisation AURA' : 'AURA Reset Code',
            html: fullHtml
        };
    }

    /**
     * Manager Welcome Email
     */
    static async getManagerWelcomeEmail(data: { firstName: string, lastName: string, email: string, loginUrl: string, temporaryPassword?: string }): Promise<EmailOptions> {
        const greeting = `Bonjour ${data.firstName} ${data.lastName},`;
        let content = `
      <p>Votre compte Manager a été créé avec succès sur la plateforme AURA Learning.</p>
      <p>En tant que manager, vous avez accès à un tableau de bord dédié pour animer des classes, suivre la progression de vos étudiants, et évaluer les simulations d'expression orale.</p>
    `;

        if (data.temporaryPassword) {
            content += `
        <div style="background-color: #f8fafc; border-left: 4px solid #0ea5e9; padding: 16px; margin: 20px 0; border-radius: 0 8px 8px 0;">
          <p style="margin-top: 0; font-weight: 600; color: #0f172a;">Vos identifiants de connexion :</p>
          <ul style="margin-bottom: 0; padding-left: 20px;">
            <li><strong>Email:</strong> ${data.email}</li>
            <li><strong>Mot de passe:</strong> <span style="font-family: monospace; background: #e2e8f0; padding: 2px 6px; border-radius: 4px;">${data.temporaryPassword}</span></li>
          </ul>
        </div>
        <p style="color: #ef4444; font-size: 14px; font-weight: 500;">⚠️ Pour des raisons de sécurité, veuillez changer votre mot de passe dès votre première connexion.</p>
      `;
        }

        const checklist = [
            "Configurez votre profil professionnel",
            "Consultez les guides d'utilisation de la plateforme manager",
            "Changez votre mot de passe temporaire"
        ];

        const htmlContent = BaseTemplate.generateEmailContent(
            'Bienvenue dans l\'équipe AURA Learning',
            greeting,
            content,
            'Se connecter au portail Manager',
            data.loginUrl,
            checklist
        );

        const fullHtml = await BaseTemplate.wrapEmailWithProfessionalDesign(htmlContent);

        return {
            to: data.email,
            subject: 'Vos accès Manager AURA Learning Platform',
            html: fullHtml
        };
    }
}
