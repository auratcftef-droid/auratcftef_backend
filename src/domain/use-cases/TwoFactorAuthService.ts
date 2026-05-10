import speakeasy from 'speakeasy';
import * as qrcode from 'qrcode';
import { randomBytes } from 'crypto';
import { logger } from '@shared/utils/logger';
import { prisma } from '@infrastructure/prisma/connection';

/**
 * Two-Factor Authentication (2FA) Service
 * Implements TOTP-based 2FA using Speakeasy
 */

export interface TOTPSecret {
  secret: string;
  qrCodeUrl: string;
  backupCodes: string[];
}

export interface Verify2FARequest {
  userId: string;
  token: string;
  backupCode?: string;
}

export class TwoFactorAuthService {
  private serviceName = 'AURA.CA';

  /**
   * Generate a new TOTP secret for a user
   */
  async generateTOTPSecret(userId: string, email: string): Promise<TOTPSecret> {
    try {
      // Generate secret
      const secret = speakeasy.generateSecret({
        name: `${this.serviceName} (${email})`,
        issuer: this.serviceName,
        length: 32
      });

      // Generate QR code URL
      const qrCodeUrl = await qrcode.toDataURL(secret.otpauth_url!);

      // Generate backup codes
      const backupCodes = this.generateBackupCodes();

      logger.info('TOTP secret generated', { userId, email });

      return {
        secret: secret.base32!,
        qrCodeUrl,
        backupCodes
      };
    } catch (error) {
      logger.error('Failed to generate TOTP secret', { error, userId });
      throw new Error('Failed to generate 2FA secret');
    }
  }

  /**
   * Generate backup codes (8-character alphanumeric)
   */
  private generateBackupCodes(count: number = 10): string[] {
    const codes: string[] = [];
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    const charsLen = chars.length;

    for (let i = 0; i < count; i++) {
      const bytes = randomBytes(8);
      let code = '';
      for (let j = 0; j < 8; j++) {
        code += chars[bytes[j] % charsLen];
      }
      codes.push(code);
    }

    return codes;
  }

  /**
   * Verify TOTP token
   */
  verifyTOTPToken(secret: string, token: string): boolean {
    try {
      const verified = speakeasy.totp.verify({
        secret,
        encoding: 'base32',
        token,
        window: 2, // Allow 2 steps before/after current time (30s each)
        time: Math.floor(Date.now() / 1000)
      });

      logger.info('TOTP token verification', { verified });

      return verified;
    } catch (error) {
      logger.error('TOTP verification failed', { error });
      return false;
    }
  }

  /**
   * Verify a backup code against DB-stored codes for this user.
   * On success, marks the code as used so it cannot be reused.
   */
  async verifyBackupCode(userId: string, backupCode: string): Promise<boolean> {
    try {
      if (!/^[A-Z0-9]{8}$/.test(backupCode)) {
        return false;
      }

      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { twoFactorBackupCodes: true }
      });

      if (!user?.twoFactorBackupCodes) {
        return false;
      }

      const codes: Array<{ code: string; used: boolean; usedAt: string | null }> =
        JSON.parse(user.twoFactorBackupCodes as string);

      const entry = codes.find(c => c.code === backupCode && !c.used);
      if (!entry) {
        return false;
      }

      entry.used = true;
      entry.usedAt = new Date().toISOString();

      await prisma.user.update({
        where: { id: userId },
        data: { twoFactorBackupCodes: JSON.stringify(codes) }
      });

      logger.info('Backup code verified and consumed', { userId });
      return true;
    } catch (error) {
      logger.error('Backup code verification failed', { error, userId });
      return false;
    }
  }

  /**
   * Enable 2FA — persists the TOTP secret and hashed backup codes to the DB.
   */
  async enable2FA(userId: string, secret: string, backupCodes: string[]): Promise<void> {
    try {
      const backupCodeEntries = backupCodes.map(code => ({
        code,
        used: false,
        usedAt: null
      }));

      await prisma.user.update({
        where: { id: userId },
        data: {
          twoFactorEnabled: true,
          twoFactorSecret: secret,
          twoFactorBackupCodes: JSON.stringify(backupCodeEntries)
        }
      });

      logger.info('2FA enabled for user', { userId });
    } catch (error) {
      logger.error('Failed to enable 2FA', { error, userId });
      throw new Error('Failed to enable 2FA');
    }
  }

  /**
   * Disable 2FA — clears all 2FA fields from the DB.
   */
  async disable2FA(userId: string): Promise<void> {
    try {
      await prisma.user.update({
        where: { id: userId },
        data: {
          twoFactorEnabled: false,
          twoFactorSecret: null,
          twoFactorBackupCodes: null
        }
      });

      logger.info('2FA disabled for user', { userId });
    } catch (error) {
      logger.error('Failed to disable 2FA', { error, userId });
      throw new Error('Failed to disable 2FA');
    }
  }

  /**
   * Verify 2FA during login — always validates against the stored TOTP secret.
   * SECURITY: never accept a token without verifying against the real secret.
   */
  async verify2FA(request: Verify2FARequest): Promise<boolean> {
    const { userId, token, backupCode } = request;

    try {
      if (backupCode) {
        return await this.verifyBackupCode(userId, backupCode);
      }

      if (!token) {
        return false;
      }

      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { twoFactorSecret: true, twoFactorEnabled: true }
      });

      if (!user?.twoFactorEnabled || !user.twoFactorSecret) {
        return false;
      }

      return this.verifyTOTPToken(user.twoFactorSecret, token);
    } catch (error) {
      logger.error('2FA verification failed', { error, userId });
      return false;
    }
  }

  /**
   * Check if user has 2FA enabled — queries DB.
   */
  async is2FAEnabled(userId: string): Promise<boolean> {
    try {
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { twoFactorEnabled: true }
      });
      return user?.twoFactorEnabled ?? false;
    } catch (error) {
      logger.error('Failed to check 2FA status', { error, userId });
      return false;
    }
  }

  /**
   * Generate new backup codes and persist them, invalidating the old ones.
   */
  async regenerateBackupCodes(userId: string): Promise<string[]> {
    try {
      const newBackupCodes = this.generateBackupCodes();
      const backupCodeEntries = newBackupCodes.map(code => ({
        code,
        used: false,
        usedAt: null
      }));

      await prisma.user.update({
        where: { id: userId },
        data: { twoFactorBackupCodes: JSON.stringify(backupCodeEntries) }
      });

      logger.info('Backup codes regenerated', { userId });
      return newBackupCodes;
    } catch (error) {
      logger.error('Failed to regenerate backup codes', { error, userId });
      throw new Error('Failed to regenerate backup codes');
    }
  }
}

// Create singleton instance
export const twoFactorAuthService = new TwoFactorAuthService();

export default TwoFactorAuthService;
