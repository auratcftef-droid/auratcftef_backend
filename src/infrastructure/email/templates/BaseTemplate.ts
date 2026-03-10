import fs from 'fs';
import path from 'path';
import { logger } from '@shared/utils/logger';

export class BaseTemplate {
    /**
     * Get logo as base64 data URI for emails (embedded directly)
     */
    protected static async getLogoDataUri(): Promise<string> {
        try {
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
                    await fs.promises.access(logoPath, fs.constants.F_OK);
                    const logoBuffer = await fs.promises.readFile(logoPath);
                    const base64 = logoBuffer.toString('base64');
                    return `data:image/png;base64,${base64}`;
                } catch {
                    continue;
                }
            }

            logger.warn('Logo file not found in any of the expected paths');
            return '';
        } catch (error) {
            logger.error('Error generating logo base64:', error);
            return '';
        }
    }

    /**
     * Wrap email HTML content with professional design
     */
    public static async wrapEmailWithProfessionalDesign(htmlContent: string): Promise<string> {
        const logoDataUri = await this.getLogoDataUri();

        let bodyContent = htmlContent;
        const bodyMatch = htmlContent.match(/<body[^>]*>([\s\S]*)<\/body>/i);
        if (bodyMatch) {
            bodyContent = bodyMatch[1];
        }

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
    public static generateEmailContent(title: string, greeting: string, content: string, buttonText?: string, buttonUrl?: string, checklist?: string[]): string {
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
}
