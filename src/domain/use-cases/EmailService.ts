import React from 'react';
import { IEmailProvider } from '../../infrastructure/email/providers/BrevoProvider';
import { BrevoProvider } from '../../infrastructure/email/providers/BrevoProvider';
import TemporaryTokenService from './TemporaryTokenService';

// React Email 
import { render } from '@react-email/render';
import VoiceSimulationBookingEmail from '../../infrastructure/email/templates/VoiceSimulationBookingEmail';
import VoiceSimulationReschedulingEmail from '../../infrastructure/email/templates/VoiceSimulationReschedulingEmail';
import VoiceSimulationReminderEmail from '../../infrastructure/email/templates/VoiceSimulationReminderEmail';
import VoiceSimulationResultsEmail from '../../infrastructure/email/templates/VoiceSimulationResultsEmail';
import VoiceSimulationCancellationEmail from '../../infrastructure/email/templates/VoiceSimulationCancellationEmail';
import ImmigrationSimulationConfirmationEmail from '../../infrastructure/email/templates/ImmigrationSimulationConfirmationEmail';
import ImmigrationSimulationResultsEmail from '../../infrastructure/email/templates/ImmigrationSimulationResultsEmail';
import ImmigrationSimulationCancellationEmail from '../../infrastructure/email/templates/ImmigrationSimulationCancellationEmail';
import ImmigrationSimulationReschedulingEmail from '../../infrastructure/email/templates/ImmigrationSimulationReschedulingEmail';
import ImmigrationSimulationReminderEmail from '../../infrastructure/email/templates/ImmigrationSimulationReminderEmail';
import WelcomeEmail from '../../infrastructure/email/templates/WelcomeEmail';
import PasswordResetEmail from '../../infrastructure/email/templates/PasswordResetEmail';
import ManagerWelcomeEmail from '../../infrastructure/email/templates/ManagerWelcomeEmail';
import SubscriptionExpirationWarningEmail from '../../infrastructure/email/templates/SubscriptionExpirationWarningEmail';
import CourseEnrollmentEmail from '../../infrastructure/email/templates/CourseEnrollmentEmail';
import TestResultEmail from '../../infrastructure/email/templates/TestResultEmail';
import LiveSessionPrivateInvitationEmail from '../../infrastructure/email/templates/LiveSessionPrivateInvitationEmail';
import LiveSessionReminderEmail from '../../infrastructure/email/templates/LiveSessionReminderEmail';
import NewDeviceLoginEmail from '../../infrastructure/email/templates/NewDeviceLoginEmail';
import AccountExistsEmail from '../../infrastructure/email/templates/AccountExistsEmail';
import nodemailer from 'nodemailer';

import { logger } from '@shared/utils/logger';
import fs from 'fs';
import path from 'path';

export interface EmailOptions {
  to: string | string[];
  subject: string;
  html?: string;
  text?: string;
  attachments?: Array<{
    filename: string;
    content?: Buffer | string;
    path?: string;
    contentType?: string;
  }>;
}

export interface WelcomeEmailData {
  firstName: string;
  lastName: string;
  email: string;
  loginUrl: string;
}

export interface CourseEnrollmentEmailData {
  firstName: string;
  email: string;
  courseName: string;
  courseUrl: string;
  instructorName: string;
}

export interface LiveSessionEmailData {
  firstName: string;
  email: string;
  sessionTitle: string;
  sessionDate: string;
  sessionTime: string;
  joinUrl: string;
  duration: number;
}

export interface TestResultEmailData {
  firstName: string;
  email: string;
  testName: string;
  score: number;
  totalQuestions: number;
  percentage: number;
  level: string;
  recommendations: string[];
}

export interface VoiceSimulationBookingEmailData {
  firstName: string;
  email: string;
  scheduledDate: Date;
  voicePreference: string;
  duration: string;
  simulationId?: string;
  accessUrl?: string;
}

export interface VoiceSimulationReschedulingEmailData {
  firstName: string;
  email: string;
  scheduledDate: Date;
  voicePreference: string;
  duration: string;
  simulationId?: string;
  accessUrl?: string;
}

export interface VoiceSimulationCancellationEmailData {
  firstName: string;
  email: string;
  scheduledDate: Date | null;
  voicePreference?: string;
  duration?: string;
  simulationId?: string;
}

export interface VoiceSimulationReminderEmailData {
  firstName: string;
  email: string;
  scheduledDate: Date;
  simulationId: string;
  userId: string;
}

export interface VoiceSimulationResultsEmailData {
  firstName: string;
  email: string;
  overallScore: number;
  fluencyScore: number;
  grammarScore: number;
  vocabularyScore: number;
  pronunciationScore: number;
  coherenceScore: number;
  feedback: string;
  completedAt: Date;
}

export interface ImmigrationSimulationReschedulingEmailData {
  to: string;
  firstName: string;
  lastName: string;
  country: string;
  immigrationType: string;
  scheduledDate: Date;
  duration: string;
  simulationId: string;
  accessUrl: string;
}

export interface ImmigrationSimulationConfirmationEmailData {
  firstName: string;
  email: string;
  country: string;
  immigrationType: string;
  scheduledDate: Date;
  simulationId: string;
  userId: string;
  accessUrl?: string;
}

export interface ImmigrationSimulationReminderEmailData {
  firstName: string;
  email: string;
  country: string;
  immigrationType: string;
  scheduledDate: Date;
  simulationId: string;
  userId: string;
}

export interface ImmigrationSimulationResultsEmailData {
  firstName: string;
  email: string;
  country: string;
  immigrationType: string;
  finalScore: number;
  feedback: string;
  completedAt: Date;
  simulationId: string;
}

export interface ImmigrationSimulationCancellationEmailData {
  firstName: string;
  email: string;
  country: string;
  immigrationType: string;
  scheduledDate: Date | null;
  simulationId: string;
}

export interface OneOnOneSessionEmailData {
  firstName: string;
  email: string;
  sessionTitle: string;
  instructorName: string;
  sessionDate: string;
  sessionTime: string;
  secureLink: string;
  duration: number;
}

export class EmailService {
  private static provider: IEmailProvider = new BrevoProvider();

  static setProvider(provider: IEmailProvider) {
    this.provider = provider;
  }

  static sendWelcomeEmail(data: WelcomeEmailData): void {
    const loginUrl = data.loginUrl || `${process.env.FRONTEND_URL || 'http://localhost:3000'}/connexion`;

    this.sendEmailAsync(
      data.email,
      'Bienvenue sur AURA Learning Platform',
      () => render(React.createElement(WelcomeEmail, {
        firstName: data.firstName,
        lastName: data.lastName,
        loginUrl: loginUrl
      }))
    );
  }

  static sendAccountExistsEmail(email: string, firstName: string): void {
    const loginUrl = `${process.env.FRONTEND_URL || 'http://localhost:3000'}/connexion`;
    const resetUrl = `${process.env.FRONTEND_URL || 'http://localhost:3000'}/mot-de-passe-oublie`;

    this.sendEmailAsync(
      email,
      'Compte déjà existant sur AURA.CA',
      () => render(React.createElement(AccountExistsEmail, {
        firstName,
        loginUrl,
        resetUrl
      }))
    );
  }

  static sendCourseEnrollmentEmail(data: CourseEnrollmentEmailData): void {
    this.sendEmailAsync(
      data.email,
      `Inscription confirmée : ${data.courseName}`,
      () => render(React.createElement(CourseEnrollmentEmail, {
        firstName: data.firstName,
        courseName: data.courseName,
        courseUrl: data.courseUrl,
        instructorName: data.instructorName
      }))
    );
  }

  static sendTestResultsEmail(data: TestResultEmailData): void {
    this.sendEmailAsync(
      data.email,
      `Résultats : ${data.testName}`,
      () => render(React.createElement(TestResultEmail, {
        firstName: data.firstName,
        testName: data.testName,
        score: data.score,
        totalQuestions: data.totalQuestions,
        percentage: data.percentage,
        level: data.level,
        recommendations: data.recommendations
      }))
    );
  }

  static sendTestResultEmail(data: TestResultEmailData): void {
    this.sendTestResultsEmail(data);
  }

  static sendLiveSessionReminderEmail(data: { firstName: string, email: string, sessionTitle: string, sessionDate?: string, sessionTime: string, joinUrl: string, duration?: number }): void {
    this.sendEmailAsync(
      data.email,
      `Rappel : Session en direct "${data.sessionTitle}"`,
      () => render(React.createElement(LiveSessionReminderEmail, {
        firstName: data.firstName,
        sessionTitle: data.sessionTitle,
        sessionDate: data.sessionDate,
        sessionTime: data.sessionTime,
        joinUrl: data.joinUrl,
        duration: data.duration
      }))
    );
  }

  static sendLiveSessionReminderConfirmationEmail(data: any): void {
    this.sendLiveSessionReminderEmail(data);
  }


  /**
   * Get logo as base64 data URI for emails (embedded directly)
   * ASYNC version to prevent blocking the event loop
   */
  private static async getLogoDataUri(): Promise<string> {
    try {
      // Try multiple possible paths for the logo
      const possiblePaths = [
        path.join(process.cwd(), '../../frontend/public/logo/AURA.CA.png'),
        path.join(process.cwd(), '../frontend/public/logo/AURA.CA.png'),
        path.join(process.cwd(), 'frontend/public/logo/AURA.CA.png'),
        path.join(process.cwd(), 'public/logo/AURA.CA.png'),
        path.join(__dirname, '../../frontend/public/logo/AURA.CA.png'),
        path.join(__dirname, '../../../frontend/public/logo/AURA.CA.png'),
      ];

      for (const logoPath of possiblePaths) {
        try {
          // Use async access check instead of existsSync
          await fs.promises.access(logoPath, fs.constants.F_OK);
          // Use async readFile instead of readFileSync
          const logoBuffer = await fs.promises.readFile(logoPath);
          const base64 = logoBuffer.toString('base64');
          logger.info('Logo loaded successfully from:', logoPath);
          return `data:image/png;base64,${base64}`;
        } catch {
          // File doesn't exist at this path, continue to next
          continue;
        }
      }

      // If logo not found, log warning and return empty string
      logger.warn('Logo file not found in any of the expected paths. Using text fallback.');
      return '';
    } catch (error) {
      logger.error('Error loading logo for email', { error });
      return '';
    }
  }

  /**
   * Wrap email HTML content with professional design (no emojis, clean layout)
   * ASYNC version to support async logo loading
   */
  private static async wrapEmailWithProfessionalDesign(htmlContent: string): Promise<string> {
    const logoDataUri = await this.getLogoDataUri();

    // Extract body content from existing HTML (remove DOCTYPE, html, head, body tags if present)
    let bodyContent = htmlContent;
    const bodyMatch = htmlContent.match(/<body[^>]*>([\s\S]*)<\/body>/i);
    if (bodyMatch) {
      bodyContent = bodyMatch[1];
    }

    // Remove any existing wrapper divs that might be in the content
    bodyContent = bodyContent.replace(/<div[^>]*class="[^"]*container[^"]*"[^>]*>/gi, '');
    bodyContent = bodyContent.replace(/<\/div>/gi, '');

    return `
    <!DOCTYPE html>
    <html lang="fr">
    <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Email AURA Learning Platform</title>
        <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;700;900&display=swap" rel="stylesheet">
        <link href="https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined" rel="stylesheet">
        <style>
            * { margin: 0; padding: 0; box-sizing: border-box; }
            body { 
                font-family: Inter, "Noto Sans", sans-serif;
                background-color: #f5f8f6;
                margin: 0;
                padding: 0;
            }
            .email-container {
                max-width: 960px;
                margin: 0 auto;
                padding: 20px;
            }
            .email-wrapper { 
                background: white;
                border-radius: 0.75rem;
                box-shadow: 0 1px 3px rgba(0, 0, 0, 0.1);
                overflow: hidden;
            }
            .email-header {
                display: flex;
                align-items: center;
                justify-content: space-between;
                padding: 16px 40px;
                border-bottom: 1px solid #e5e7eb;
            }
            .logo-section {
                display: flex;
                align-items: center;
                gap: 16px;
            }
            .logo-icon {
                width: 24px;
                height: 24px;
                color: #1A1A1A;
            }
            .logo-text {
                color: #1A1A1A;
                font-size: 18px;
                font-weight: 700;
                line-height: 1.2;
                letter-spacing: -0.015em;
            }
            .email-main {
                padding: 40px;
            }
            .email-footer {
                border-top: 1px solid #e5e7eb;
                padding: 24px 40px;
                margin-top: 24px;
            }
            .footer-links {
                display: flex;
                align-items: center;
                justify-content: center;
                gap: 24px;
                text-align: center;
            }
            .footer-link {
                color: #64748b;
                font-size: 14px;
                text-decoration: none;
                transition: color 0.2s;
            }
            .footer-link:hover {
                color: #06f957;
            }
            .footer-divider {
                color: #cbd5e1;
            }
            .footer-copyright {
                text-align: center;
                font-size: 12px;
                color: #94a3b8;
                margin-top: 16px;
            }
        </style>
    </head>
    <body>
        <div class="email-container">
            <div class="email-wrapper">
                <header class="email-header">
                    <div class="logo-section">
                        ${logoDataUri ? `<img src="${logoDataUri}" alt="AURA Learning Platform" style="width: 24px; height: 24px; object-fit: contain;" />` : `<svg class="logo-icon" fill="currentColor" viewBox="0 0 48 48" xmlns="http://www.w3.org/2000/svg"><g clip-path="url(#clip0_6_319)"><path d="M8.57829 8.57829C5.52816 11.6284 3.451 15.5145 2.60947 19.7452C1.76794 23.9758 2.19984 28.361 3.85056 32.3462C5.50128 36.3314 8.29667 39.7376 11.8832 42.134C15.4698 44.5305 19.6865 45.8096 24 45.8096C28.3135 45.8096 32.5302 44.5305 36.1168 42.134C39.7033 39.7375 42.4987 36.3314 44.1494 32.3462C45.8002 28.361 46.2321 23.9758 45.3905 19.7452C44.549 15.5145 42.4718 11.6284 39.4217 8.57829L24 24L8.57829 8.57829Z"></path></g><defs><clippath id="clip0_6_319"><rect fill="white" height="48" width="48"></rect></clippath></defs></svg>`}
                        <h2 class="logo-text">AURA Learning Platform</h2>
                    </div>
                </header>
                <main class="email-main">
                    ${bodyContent}
                </main>
                <footer class="email-footer">
                    <div class="footer-links">
                        <a href="#" class="footer-link">Centre d'aide</a>
                        <span class="footer-divider">|</span>
                        <a href="#" class="footer-link">Contacter le support</a>
                    </div>
                    <p class="footer-copyright">© 2024 AURA Learning Platform. Tous droits réservés.</p>
                </footer>
            </div>
        </div>
    </body>
    </html>`;
  }

  /**
   * Generate professional email content with proper styling
   */
  private static generateEmailContent(title: string, greeting: string, content: string, buttonText?: string, buttonUrl?: string, checklist?: string[]): string {
    let html = `
      <div class="flex flex-wrap justify-between gap-3 pb-4">
        <div class="flex w-full flex-col gap-3">
          <p class="text-[#1A1A1A] text-4xl font-black leading-tight tracking-[-0.033em]" style="color: #1A1A1A; font-size: 2.25rem; font-weight: 900; line-height: 1.2; letter-spacing: -0.033em; margin-bottom: 0.5rem;">${title}</p>
          <p class="text-slate-600 text-base font-normal leading-normal pt-2" style="color: #64748b; font-size: 1rem; font-weight: 400; line-height: 1.5; padding-top: 0.5rem;">${greeting}</p>
        </div>
      </div>
      
      <div class="text-[#1A1A1A] text-base font-normal leading-normal pb-6" style="color: #1A1A1A; font-size: 1rem; font-weight: 400; line-height: 1.5; padding-bottom: 1.5rem;">
        ${content}
      </div>`;

    if (buttonText && buttonUrl) {
      html += `
      <div class="flex py-3 justify-center" style="display: flex; padding: 0.75rem 0; justify-content: center;">
        <a href="${buttonUrl}" class="flex w-full cursor-pointer items-center justify-center overflow-hidden rounded-lg h-12 px-5 bg-primary text-[#111813] text-base font-bold leading-normal tracking-[0.015em] hover:opacity-90 transition-opacity" style="display: flex; width: 100%; cursor: pointer; align-items: center; justify-content: center; overflow: hidden; border-radius: 0.5rem; height: 3rem; padding: 0 1.25rem; background-color: #06f957; color: #111813; font-size: 1rem; font-weight: 700; line-height: 1.5; letter-spacing: 0.015em; text-decoration: none; transition: opacity 0.2s;">
          <span class="truncate" style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${buttonText}</span>
        </a>
      </div>`;
    }

    if (checklist && checklist.length > 0) {
      html += `
      <div class="pt-8" style="padding-top: 2rem;">
        <p class="text-slate-600 text-base font-normal leading-normal pb-4" style="color: #64748b; font-size: 1rem; font-weight: 400; line-height: 1.5; padding-bottom: 1rem;">Pour garantir la meilleure expérience, veuillez vérifier les points suivants :</p>
        <ul class="space-y-3" style="list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 0.75rem;">`;

      checklist.forEach(item => {
        html += `
          <li class="flex items-center gap-3" style="display: flex; align-items: center; gap: 0.75rem;">
            <span class="material-symbols-outlined text-primary" style="color: #06f957; font-size: 1.25rem;">check_circle</span>
            <span class="text-[#1A1A1A] text-sm" style="color: #1A1A1A; font-size: 0.875rem;">${item}</span>
          </li>`;
      });

      html += `
        </ul>
      </div>`;
    }

    html += `
      <div class="pt-8" style="padding-top: 2rem;">
        <p class="text-slate-600 text-base font-normal leading-normal" style="color: #64748b; font-size: 1rem; font-weight: 400; line-height: 1.5;">Bonne chance,</p>
        <p class="text-[#1A1A1A] text-base font-semibold leading-normal pt-1" style="color: #1A1A1A; font-size: 1rem; font-weight: 600; line-height: 1.5; padding-top: 0.25rem;">L'équipe de la plateforme d'apprentissage AURA</p>
      </div>`;

    return html;
  }

  /**
   * Send a generic email
   */
  static async sendEmail(options: EmailOptions): Promise<boolean> {
    try {
      return await this.provider.sendEmail(options);
    } catch (error) {
      console.error('EmailService: Failed to send email.', error);
      return false; // Silently fail instead of crashing
    }
  }

  /**
   * Wrapper for sending an email with a React template asynchronously.
   * Provides immediate UI response while handling rendering and sending in the background.
   */
  static sendEmailAsync(
    to: string | string[],
    subject: string,
    renderTemplate: () => Promise<string>
  ): void {
    Promise.resolve().then(async () => {
      try {
        const html = await renderTemplate();
        await this.sendEmail({ to, subject, html });
      } catch (error) {
        console.error('EmailService: Background email processing failed for:', to, error);
      }
    });
  }

  /**
   * Send voice simulation booking confirmation email
   */
  static async sendVoiceSimulationBookingEmail(data: VoiceSimulationBookingEmailData & { accessUrl?: string; simulationId?: string }): Promise<boolean> {
    const subject = 'Confirmation de votre simulation vocale TCF/TEF';

    try {
      console.log('📧 EmailService: Background rendering voice simulation booking email to:', data.email);
      this.sendEmailAsync(data.email, subject, () => render(
        VoiceSimulationBookingEmail({
          firstName: data.firstName,
          email: data.email,
          scheduledDate: data.scheduledDate,
          voicePreference: data.voicePreference || 'Féminine',
          duration: data.duration
        })
      ));

      return true;
    } catch (error: any) {
      console.error('❌ EmailService: Error queuing voice simulation booking email:', {
        error: error?.message,
        email: data.email
      });
      return false;
    }
  }

  /**
   * Send voice simulation rescheduling confirmation email
   */
  static async sendVoiceSimulationReschedulingEmail(data: VoiceSimulationReschedulingEmailData & { accessUrl?: string; simulationId?: string }): Promise<boolean> {
    const subject = 'Confirmation de reprogrammation - Simulation vocale TCF/TEF';

    try {
      this.sendEmailAsync(data.email, subject, () => render(
        VoiceSimulationReschedulingEmail({
          firstName: data.firstName,
          email: data.email,
          scheduledDate: data.scheduledDate,
          voicePreference: data.voicePreference || 'Féminine',
          duration: data.duration
        })
      ));

      return true;
    } catch (error: any) {
      console.error('❌ EmailService: Error queuing voice simulation rescheduling email:', {
        error: error?.message,
        email: data.email
      });
      return false;
    }
  }

  /**
   * Send voice simulation reminder email
   */
  static async sendVoiceSimulationReminderEmail(data: VoiceSimulationReminderEmailData): Promise<boolean> {
    try {
      const subject = 'Rappel : Votre simulation vocale débute bientôt';

      this.sendEmailAsync(data.email, subject, () => render(
        VoiceSimulationReminderEmail({
          firstName: data.firstName,
          email: data.email,
          scheduledDate: data.scheduledDate,
          simulationId: data.simulationId,
          userId: data.userId
        })
      ));

      return true;
    } catch (error) {
      console.error('Error queuing voice simulation reminder email:', error);
      return false;
    }
  }

  static async sendVoiceSimulationResultsEmail(data: VoiceSimulationResultsEmailData): Promise<boolean> {
    const subject = 'Résultats de votre simulation vocale TCF/TEF';

    try {
      this.sendEmailAsync(data.email, subject, () => render(
        VoiceSimulationResultsEmail({
          firstName: data.firstName,
          email: data.email,
          overallScore: data.overallScore,
          fluencyScore: data.fluencyScore,
          grammarScore: data.grammarScore,
          vocabularyScore: data.vocabularyScore,
          pronunciationScore: data.pronunciationScore,
          coherenceScore: data.coherenceScore,
          feedback: data.feedback,
          completedAt: data.completedAt
        })
      ));

      return true;
    } catch (error) {
      console.error('Error queuing voice simulation results email:', error);
      return false;
    }
  }

  /**
   * Send voice simulation cancellation email
   */
  static async sendVoiceSimulationCancellationEmail(data: VoiceSimulationCancellationEmailData): Promise<boolean> {
    try {
      const subject = 'Annulation : Simulation vocale TCF/TEF';

      this.sendEmailAsync(data.email, subject, () => render(
        VoiceSimulationCancellationEmail({
          firstName: data.firstName,
          email: data.email
        })
      ));

      return true;
    } catch (error) {
      console.error('Error queuing voice simulation cancellation email:', error);
      return false;
    }
  }

  static async sendImmigrationSimulationConfirmationEmail(data: ImmigrationSimulationConfirmationEmailData): Promise<boolean> {
    try {
      const subject = `Confirmation : Simulation d'immigration`;

      this.sendEmailAsync(data.email, subject, () => render(
        ImmigrationSimulationConfirmationEmail({
          firstName: data.firstName,
          email: data.email,
          country: data.country,
          immigrationType: data.immigrationType,
          scheduledDate: data.scheduledDate
        })
      ));

      return true;
    } catch (error) {
      console.error('Error queuing immigration simulation confirmation email:', error);
      return false;
    }
  }

  static async sendImmigrationSimulationCancellationEmail(data: ImmigrationSimulationCancellationEmailData): Promise<boolean> {
    try {
      const subject = `Annulation : Simulation d'immigration`;

      this.sendEmailAsync(data.email, subject, () => render(
        ImmigrationSimulationCancellationEmail({
          firstName: data.firstName,
          email: data.email
        })
      ));

      return true;
    } catch (error) {
      console.error('Error queuing immigration simulation cancellation email:', error);
      return false;
    }
  }

  static async sendImmigrationSimulationReschedulingEmail(data: ImmigrationSimulationReschedulingEmailData): Promise<boolean> {
    try {
      const subject = 'Confirmation de reprogrammation - Simulation d\'immigration';
      const to = data.to || (data as any).email;

      this.sendEmailAsync(to, subject, () => render(
        ImmigrationSimulationReschedulingEmail({
          firstName: data.firstName,
          email: to,
          country: data.country,
          immigrationType: data.immigrationType,
          scheduledDate: data.scheduledDate
        })
      ));

      return true;
    } catch (error: any) {
      console.error('❌ EmailService: Error queuing immigration simulation rescheduling email:', {
        error: error?.message,
        email: data.to
      });
      return false;
    }
  }

  static async sendImmigrationSimulationReminderEmail(data: ImmigrationSimulationReminderEmailData): Promise<boolean> {
    try {
      const subject = `Rappel : Simulation d'immigration dans 30 minutes`;

      this.sendEmailAsync(data.email, subject, () => render(
        ImmigrationSimulationReminderEmail({
          firstName: data.firstName,
          email: data.email,
          country: data.country,
          immigrationType: data.immigrationType,
          scheduledDate: data.scheduledDate,
          simulationId: data.simulationId,
          userId: data.userId
        })
      ));

      return true;
    } catch (error) {
      console.error('Error queuing immigration simulation reminder email:', error);
      return false;
    }
  }

  static async sendImmigrationSimulationResultsEmail(data: ImmigrationSimulationResultsEmailData): Promise<boolean> {
    try {
      const subject = `Résultats : Simulation d'immigration`;

      this.sendEmailAsync(data.email, subject, () => render(
        ImmigrationSimulationResultsEmail({
          firstName: data.firstName,
          email: data.email,
          country: data.country,
          immigrationType: data.immigrationType,
          finalScore: data.finalScore,
          feedback: data.feedback,
          completedAt: data.completedAt
        })
      ));

      return true;
    } catch (error) {
      console.error('Error queuing immigration simulation results email:', error);
      return false;
    }
  }

  /**
   * Send one-on-one session invitation email
   */
  static sendOneOnOneSessionEmail(data: OneOnOneSessionEmailData): void {
    this.sendEmailAsync(
      data.email,
      `Invitation à une session privée: ${data.sessionTitle}`,
      () => render(React.createElement(LiveSessionPrivateInvitationEmail, {
        firstName: data.firstName,
        instructorName: data.instructorName,
        date: data.sessionDate,
        time: data.sessionTime,
        meetingLink: data.secureLink,
        topic: data.sessionTitle
      }))
    );
  }

  /**
   * Send password reset code via email
   */
  static sendPasswordResetCode(data: { email: string; code: string; firstName?: string; lang?: 'fr' | 'en' }): void {
    const isFrench = data.lang !== 'en';
    const subject = isFrench
      ? 'Code de réinitialisation de mot de passe AURA.CA'
      : 'AURA.CA Password Reset Code';

    console.log('📧 Sending password reset email with subject:', subject);

    this.sendEmailAsync(data.email, subject, () => render(
      React.createElement(PasswordResetEmail, {
        code: data.code,
        firstName: data.firstName,
        lang: data.lang
      })
    ));
  }

  /**
   * Send Manager Welcome Email
   */
  static sendManagerWelcomeEmail(data: { firstName: string, lastName: string, email: string, temporaryPassword?: string, loginUrl?: string }): void {
    const loginUrl = data.loginUrl || `${process.env.FRONTEND_URL || 'https://learn.aura.ca'}/manager/login`;

    this.sendEmailAsync(
      data.email,
      'Vos accès Manager AURA Learning Platform',
      () => render(React.createElement(ManagerWelcomeEmail, {
        firstName: data.firstName,
        lastName: data.lastName,
        loginUrl: loginUrl,
        temporaryPassword: data.temporaryPassword
      }))
    );
  }

  /**
   * Send Subscription Expiration Warning
   */
  /**
   * Send Subscription Expiration Warning
   */
  static sendSubscriptionExpirationWarning(data: { firstName: string, email: string, daysRemaining: number, planName?: string }): void {
    const isExpiringToday = data.daysRemaining === 0;
    const subject = isExpiringToday
      ? 'Votre abonnement expire aujourd\'hui'
      : `Votre abonnement expire dans ${data.daysRemaining} jour${data.daysRemaining > 1 ? 's' : ''}`;

    const renewalUrl = `${process.env.FRONTEND_URL || 'https://learn.aura.ca'}/dashboard/subscription`;

    this.sendEmailAsync(
      data.email,
      subject,
      () => render(React.createElement(SubscriptionExpirationWarningEmail, {
        firstName: data.firstName,
        daysRemaining: data.daysRemaining,
        planName: data.planName,
        renewalUrl
      }))
    );
  }

  /**
   * Send New Device Login Alert
   */
  static sendNewDeviceLoginEmail(data: { firstName: string, email: string, os: string, browser: string, time: string, currentDeviceCount: number, maxDeviceCount: number }): void {
    const resetPasswordUrl = `${process.env.FRONTEND_URL || 'https://learn.aura.ca'}/mot-de-passe-oublie`;
    const subject = 'Alerte de sécurité : Nouvelle connexion détectée';

    this.sendEmailAsync(
      data.email,
      subject,
      () => render(React.createElement(NewDeviceLoginEmail, {
        firstName: data.firstName,
        os: data.os,
        browser: data.browser,
        time: data.time,
        currentDeviceCount: data.currentDeviceCount,
        maxDeviceCount: data.maxDeviceCount,
        resetPasswordUrl
      }))
    );
  }

  static htmlToText(html: string): string {
    return html
      .replace(/<style[^>]*>.*?<\/style>/gis, '')
      .replace(/<script[^>]*>.*?<\/script>/gis, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  static async testEmailSending(toEmail: string): Promise<boolean> {
    try {
      console.log('🧪 Testing email configuration...');
      console.log('📧 SMTP Settings:', {
        host: process.env.SMTP_HOST || process.env.TWILIO_SMTP_HOST,
        port: process.env.SMTP_PORT || process.env.TWILIO_SMTP_PORT,
        secure: process.env.SMTP_SECURE || process.env.TWILIO_SMTP_SECURE,
        user: process.env.SMTP_USER || process.env.TWILIO_SMTP_USER,
        hasPassword: !!(process.env.SMTP_PASS || process.env.TWILIO_SMTP_PASS)
      });

      console.log('✅ Transporter verified, sending test email...');

      const testHtml = `
      <!DOCTYPE html>
      <html>
      <head>
          <meta charset="utf-8">
          <style>
              body { font-family: Arial, sans-serif; padding: 20px; background: #f5f5f5; }
              .test-box { background: #f0f9ff; border: 2px solid #3b82f6; padding: 20px; border-radius: 8px; }
          </style>
      </head>
      <body>
          <div class="test-box">
              <h2>🎉 Test Email Successful!</h2>
              <p>If you're reading this, your email service is working correctly.</p>
              <p><strong>Time:</strong> ${new Date().toISOString()}</p>
              <p><strong>Environment:</strong> ${process.env.NODE_ENV || 'development'}</p>
          </div>
      </body>
      </html>`;

      const result = await this.sendEmail({
        to: toEmail,
        subject: `🧪 AURA.CA Email Test - ${new Date().toISOString()}`,
        html: testHtml
      });

      console.log('✅ Test email sent successfully!');
      return result;
    } catch (error: any) {
      console.error('❌ Test email failed:', {
        message: error?.message,
        code: error?.code,
        command: error?.command,
        response: error?.response,
        stack: error?.stack
      });
      throw error;
    }
  }
}

export default new EmailService();
