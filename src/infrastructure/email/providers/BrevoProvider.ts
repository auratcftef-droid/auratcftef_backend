import nodemailer from 'nodemailer';
import { logger } from '@shared/utils/logger';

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

export interface IEmailProvider {
    sendEmail(options: EmailOptions): Promise<boolean>;
    verifyConnection(): Promise<boolean>;
}

export class BrevoProvider implements IEmailProvider {
    private transporter: nodemailer.Transporter;
    private isVerified = false;

    constructor() {
        this.transporter = nodemailer.createTransport({
            host: process.env.SMTP_HOST || process.env.TWILIO_SMTP_HOST || 'smtp-relay.brevo.com',
            port: parseInt(process.env.SMTP_PORT || process.env.TWILIO_SMTP_PORT || '587'),
            secure: process.env.SMTP_SECURE === 'true' || process.env.TWILIO_SMTP_SECURE === 'true',
            auth: {
                user: process.env.SMTP_USER || process.env.TWILIO_SMTP_USER,
                pass: process.env.SMTP_PASS || process.env.TWILIO_SMTP_PASS
            },
            ...(process.env.TWILIO_SMTP_HOST && {
                pool: true,
                maxConnections: 1,
                rateDelta: 1000,
                rateLimit: 14
            })
        });
    }

    async verifyConnection(): Promise<boolean> {
        if (this.isVerified) return true;
        try {
            await this.transporter.verify();
            this.isVerified = true;
            logger.info('BrevoProvider: SMTP transporter verified and ready');
            return true;
        } catch (error: any) {
            logger.error('BrevoProvider: SMTP transporter verification failed', {
                error: error?.message,
                code: error?.code
            });
            return false;
        }
    }

    async sendEmail(options: EmailOptions): Promise<boolean> {
        try {
            const isReady = await this.verifyConnection();
            if (!isReady) {
                throw new Error('SMTP connection is not ready');
            }

            const fromAddress = `${process.env.EMAIL_FROM_NAME || 'AURA.CA'} <${process.env.EMAIL_FROM_ADDRESS || process.env.SMTP_USER || process.env.TWILIO_SMTP_USER || 'noreply@tcftef.com'}>`;
            const replyToAddress = process.env.EMAIL_REPLY_TO || process.env.EMAIL_FROM_ADDRESS || 'periclesngon01@gmail.com';

            const mailOptions = {
                from: fromAddress,
                replyTo: replyToAddress,
                to: options.to,
                subject: options.subject,
                html: options.html,
                text: options.text,
                attachments: options.attachments
            };

            const info = await this.transporter.sendMail(mailOptions);
            logger.info('Email sent successfully via BrevoProvider', { messageId: info.messageId, to: options.to });
            return true;
        } catch (error: any) {
            logger.error('BrevoProvider: Error sending email', {
                to: options.to,
                subject: options.subject,
                error: error?.message
            });
            return false;
        }
    }
}
