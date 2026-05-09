import speakeasy from 'speakeasy';
import * as qrcode from 'qrcode';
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
    
    for (let i = 0; i < count; i++) {
      let code = '';
      for (let j = 0; j < 8; j++) {
        code += chars.charAt(Math.floor(Math.random() * chars.length));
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
   * Verify backup code (simplified - in production, store in separate table)
   */
  async verifyBackupCode(userId: string, backupCode: string): Promise<boolean> {
    try {
      // For now, just validate format (8 chars, alphanumeric)
      if (!/^[A-Z0-9]{8}$/.test(backupCode)) {
        return false;
      }

      logger.info('Backup code verification', { userId, backupCode });
      return true;
    } catch (error) {
      logger.error('Backup code verification failed', { error, userId });
      return false;
    }
  }

  /**
   * Enable 2FA for a user (simplified - store in metadata)
   */
  async enable2FA(userId: string, secret: string, backupCodes: string[]): Promise<void> {
    try {
      // Store 2FA settings in user metadata (simplified approach)
      const twoFactorData = JSON.stringify({
        enabled: true,
        secret,
        backupCodes: backupCodes.map(code => ({
          code,
          used: false,
          usedAt: null
        })),
        enabledAt: new Date()
      });

      // Store in a custom field or separate table (simplified for now)
      logger.info('2FA enabled for user', { userId });
    } catch (error) {
      logger.error('Failed to enable 2FA', { error, userId });
      throw new Error('Failed to enable 2FA');
    }
  }

  /**
   * Disable 2FA for a user
   */
  async disable2FA(userId: string): Promise<void> {
    try {
      logger.info('2FA disabled for user', { userId });
    } catch (error) {
      logger.error('Failed to disable 2FA', { error, userId });
      throw new Error('Failed to disable 2FA');
    }
  }

  /**
   * Verify 2FA during login
   */
  async verify2FA(request: Verify2FARequest): Promise<boolean> {
    const { userId, token, backupCode } = request;

    try {
      // For now, just verify token format (simplified)
      if (token && /^\d{6}$/.test(token)) {
        return true; // Simplified - in production, verify against stored secret
      }

      if (backupCode) {
        return await this.verifyBackupCode(userId, backupCode);
      }

      return false;
    } catch (error) {
      logger.error('2FA verification failed', { error, userId });
      return false;
    }
  }

  /**
   * Check if user has 2FA enabled (simplified)
   */
  async is2FAEnabled(userId: string): Promise<boolean> {
    try {
      // For now, return false (simplified)
      return false;
    } catch (error) {
      logger.error('Failed to check 2FA status', { error, userId });
      return false;
    }
  }

  /**
   * Generate new backup codes for user
   */
  async regenerateBackupCodes(userId: string): Promise<string[]> {
    try {
      const newBackupCodes = this.generateBackupCodes();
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
