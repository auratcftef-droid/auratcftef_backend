import re
import os

file_path = '/home/gotti/Desktop/final defense./backend/src/domain/use-cases/EmailService.ts'

with open(file_path, 'r', encoding='utf-8') as f:
    content = f.read()

# 1. Imports
imports = """import { IEmailProvider } from '../../infrastructure/email/providers/BrevoProvider';
import { BrevoProvider } from '../../infrastructure/email/providers/BrevoProvider';
import { AuthTemplates } from '../../infrastructure/email/templates/AuthTemplates';
import { NotificationTemplates } from '../../infrastructure/email/templates/NotificationTemplates';
import nodemailer from 'nodemailer';
"""
# Replace nodemailer import to include new ones
content = re.sub(r"import nodemailer from 'nodemailer';", imports, content)

# 2. Transporter block replacement
transporter_pattern = r"private static transporter = nodemailer\.createTransport\(\{[\s\S]*?\}\);\s*private static fromAddress[^;]+;\s*private static replyToAddress[^;]+;\s*private static transporterVerified[^;]+;\s*private static transporterVerificationPromise[^;]+;"

new_provider_block = """private static provider: IEmailProvider = new BrevoProvider();

  static setProvider(provider: IEmailProvider) {
    this.provider = provider;
  }
"""

content = re.sub(transporter_pattern, new_provider_block, content)

# 3. ensureTransporterReady
ensure_ready_pattern = r"private static async ensureTransporterReady\(\): Promise<void> \{[\s\S]*?\}\s*(?=\/\*\*|\n\s*private static async getLogoDataUri)"
content = re.sub(ensure_ready_pattern, "", content)

# 4. sendEmail
send_email_pattern = r"static async sendEmail\(options: EmailOptions\): Promise<boolean> \{[\s\S]*?return true;\n    \} catch \(error\) \{[\s\S]*?return false;\n    \}\n  \}"
new_send_email = """static async sendEmail(options: EmailOptions): Promise<boolean> {
    return this.provider.sendEmail(options);
  }"""
content = re.sub(send_email_pattern, new_send_email, content)

# 5. Delegate sendWelcomeEmail
welcome_pattern = r"static async sendWelcomeEmail\(data: WelcomeEmailData\): Promise<boolean> \{[\s\S]*?catch \(error\) \{[\s\S]*?return false;\n    \}\n  \}"
new_welcome = """static async sendWelcomeEmail(data: WelcomeEmailData): Promise<boolean> {
    const options = await AuthTemplates.getWelcomeEmail(data);
    return this.sendEmail(options);
  }"""
content = re.sub(welcome_pattern, new_welcome, content)

# 6. Delegate sendPasswordResetCode
pwd_pattern = r"static async sendPasswordResetCode\(data: \{ email: string; code: string; firstName\?: string; lang\?: 'fr' \| 'en' \}\): Promise<boolean> \{[\s\S]*?catch \(error\) \{[\s\S]*?return false;\n    \}\n  \}"
new_pwd = """static async sendPasswordResetCode(data: { email: string; code: string; firstName?: string; lang?: 'fr' | 'en' }): Promise<boolean> {
    const options = await AuthTemplates.getPasswordResetEmail(data);
    return this.sendEmail(options);
  }"""
content = re.sub(pwd_pattern, new_pwd, content)

# 7. Delegate sendNewManagerWelcomeEmail
mgr_pattern = r"static async sendNewManagerWelcomeEmail\(data: WelcomeEmailData & \{ temporaryPassword\?: string \}\): Promise<boolean> \{[\s\S]*?catch \(error\) \{[\s\S]*?return false;\n    \}\n  \}"
new_mgr = """static async sendNewManagerWelcomeEmail(data: WelcomeEmailData & { temporaryPassword?: string }): Promise<boolean> {
    const options = await AuthTemplates.getManagerWelcomeEmail({
      firstName: data.firstName,
      lastName: data.lastName,
      email: data.email,
      loginUrl: data.loginUrl,
      temporaryPassword: data.temporaryPassword
    });
    return this.sendEmail(options);
  }"""
content = re.sub(mgr_pattern, new_mgr, content)

# 8. Delegate sendSubscriptionExpirationWarning
sub_pattern = r"static async sendSubscriptionExpirationWarning\(data: \{ firstName: string; email: string; daysRemaining: number; planName\?: string \}\): Promise<boolean> \{[\s\S]*?catch \(error\) \{[\s\S]*?return false;\n    \}\n  \}"
new_sub = """static async sendSubscriptionExpirationWarning(data: { firstName: string; email: string; daysRemaining: number; planName?: string }): Promise<boolean> {
    const options = await NotificationTemplates.getSubscriptionExpirationWarning(data);
    return this.sendEmail(options);
  }"""
content = re.sub(sub_pattern, new_sub, content)

# 9. Delegate sendCourseEnrollmentEmail
course_pattern = r"static async sendCourseEnrollmentEmail\(data: CourseEnrollmentEmailData\): Promise<boolean> \{[\s\S]*?catch \(error\) \{[\s\S]*?return false;\n    \}\n  \}"
new_course = """static async sendCourseEnrollmentEmail(data: CourseEnrollmentEmailData): Promise<boolean> {
    const options = await NotificationTemplates.getCourseEnrollmentEmail(data);
    return this.sendEmail(options);
  }"""
content = re.sub(course_pattern, new_course, content)

# 10. Delegate sendTestResultEmail
test_pattern = r"static async sendTestResultEmail\(data: TestResultEmailData\): Promise<boolean> \{[\s\S]*?catch \(error\) \{[\s\S]*?return false;\n    \}\n  \}"
new_test = """static async sendTestResultEmail(data: TestResultEmailData): Promise<boolean> {
    const options = await NotificationTemplates.getTestResultEmail(data);
    return this.sendEmail(options);
  }"""
content = re.sub(test_pattern, new_test, content)

# Ensure ensureTransporterReady calls inside other methods are removed
content = re.sub(r"await this\.ensureTransporterReady\(\);\s*", "", content)

# Fix testEmailSending since ensureTransporterReady is gone
test_email_pattern = r"static async testEmailSending\(toEmail: string\): Promise<boolean> \{[\s\S]*?catch \(error\) \{[\s\S]*?return false;\n    \}\n  \}"
new_test_email = """static async testEmailSending(toEmail: string): Promise<boolean> {
    try {
      const isReady = await this.provider.verifyConnection();
      if (!isReady) return false;
      return await this.sendEmail({
        to: toEmail,
        subject: 'Test Email Service - AURA Learning Platform',
        text: 'Votre service email fonctionne correctement.',
        html: '<div style="font-family: sans-serif; padding: 20px; background-color: #f5f8f6;"><div style="background: white; padding: 30px; border-radius: 8px; max-width: 600px; margin: 0 auto; box-shadow: 0 2px 4px rgba(0,0,0,0.1);"><h2 style="color: #06f957;">Test Réussi</h2><p>Le service email de AURA Learning Platform fonctionne correctement.</p></div></div>'
      });
    } catch (error) {
      return false;
    }
  }"""
content = re.sub(test_email_pattern, new_test_email, content)

with open(file_path, 'w', encoding='utf-8') as f:
    f.write(content)

print("EmailService.ts has been successfully refactored using Composition.")
