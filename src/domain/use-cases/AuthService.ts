import { prisma } from '@infrastructure/prisma/connection';
import { PasswordService } from '@shared/utils/password';
import { JWTService, TokenPayload } from '@shared/utils/jwt';
import { OAuth2Client } from 'google-auth-library';
import * as admin from 'firebase-admin';
import path from 'path';
import { EmailService } from '@domain/use-cases/EmailService';
import TwilioService from '@domain/use-cases/TwilioService';
import { cacheService } from '@domain/use-cases/CacheService';
import { SessionService, DeviceInfo } from '@domain/use-cases/SessionService';
import { getAuthError, detectLang } from '@shared/utils/authErrors';
import { ServiceUnavailableError } from '@shared/utils/errors';

// Initialize Firebase Admin SDK
if (!admin.apps.length) {
  try {
    // Option 1: Use environment variables (RECOMMENDED - no secrets in code)
    if (process.env.FIREBASE_PROJECT_ID && process.env.FIREBASE_PRIVATE_KEY && process.env.FIREBASE_CLIENT_EMAIL) {
      const privateKey = process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n');
      admin.initializeApp({
        credential: admin.credential.cert({
          projectId: process.env.FIREBASE_PROJECT_ID,
          privateKey: privateKey,
          clientEmail: process.env.FIREBASE_CLIENT_EMAIL
        }),
        projectId: process.env.FIREBASE_PROJECT_ID
      });
      console.log('✅ Firebase Admin SDK initialized with environment variables');
    }
    // Option 2: Use FIREBASE_SERVICE_ACCOUNT_JSON (base64 encoded JSON)
    else if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
      try {
        const serviceAccount = JSON.parse(Buffer.from(process.env.FIREBASE_SERVICE_ACCOUNT_JSON, 'base64').toString());
        admin.initializeApp({
          credential: admin.credential.cert(serviceAccount),
          projectId: serviceAccount.project_id
        });
        console.log('✅ Firebase Admin SDK initialized with base64 JSON');
      } catch (parseError) {
        console.error('❌ Failed to parse FIREBASE_SERVICE_ACCOUNT_JSON:', parseError);
        throw parseError;
      }
    }
    // NO FALLBACK TO JSON FILE - Security requirement
    else {
      throw new Error('Firebase Admin SDK initialization failed: No valid credentials provided');
    }
  } catch (error) {
    console.error('❌ Firebase initialization error:', error);
    console.warn('⚠️ Google authentication will not work.');
  }
}
const {
  ValidationError,
  ConflictError,
  NotFoundError,
  AuthenticationError
} = require('@shared/utils/errors');
import {
  LoginRequest,
  RegisterRequest,
  RefreshTokenRequest,
  AuthTokens,
  UserProfile
} from '@shared/types';
import { UserRole, UserStatus, SubscriptionTier } from '@prisma/client';
import { logger } from '@shared/utils/logger';

export class AuthService {
  private static readonly authUserSelect = {
    id: true,
    email: true,
    firstName: true,
    lastName: true,
    role: true,
    status: true,
    subscriptionTier: true,
    profileImage: true,
    phone: true,
    country: true,
    city: true,
    bio: true,
    lastLoginAt: true,
    emailVerifiedAt: true,
    createdAt: true,
    updatedAt: true,
    dateOfBirth: true,
    preferences: true,
    passwordHash: true
  } as const;

  /**
   * Register a new user
   */
  static async register(data: RegisterRequest): Promise<{ message: string; userId?: string; email?: string }> {
    try {
      // Check if user already exists
      const existingUser = await prisma.user.findUnique({
        where: { email: data.email.toLowerCase() }
      });

      if (existingUser) {
        logger.warn('Registration attempt with existing email (handled silently)', { email: data.email });
        // Prevents enumeration: send an "Account exists" email instead of error
        await EmailService.sendAccountExistsEmail(existingUser.email, existingUser.firstName);

        return {
          message: 'If the email is valid, a confirmation link has been sent.'
        };
      }

      // Validate password strength
      const passwordValidation = PasswordService.validatePasswordStrength(data.password);
      if (!passwordValidation.isValid) {
        throw new ValidationError(`Password validation failed: ${passwordValidation.errors.join(', ')}`);
      }

      // Determine user role (defaulting to STUDENT for public registrations)
      const userRole = UserRole.STUDENT;

      // Hash password with role-based optimization
      const passwordHash = await PasswordService.hashPassword(data.password, userRole);

      // Create user with PENDING status (requires email verification)
      const user = await prisma.user.create({
        data: {
          email: data.email.toLowerCase(),
          passwordHash,
          firstName: data.firstName,
          lastName: data.lastName,
          phone: data.phone,
          country: data.country,
          role: userRole,
          status: UserStatus.PENDING,
          subscriptionTier: SubscriptionTier.FREE
        }
      });

      // TODO: Logic to generate verification token and send verification email
      // For now, we simulate the "success" message for both paths.
      // We also do NOT generate or return JWT tokens here to prevent auto-login.

      logger.info('User registered successfully (Verification required)', { userId: user.id, email: user.email });

      return {
        message: 'If the email is valid, a confirmation link has been sent.',
        userId: user.id,
        email: user.email
      };
    } catch (error: any) {
      logger.error('Registration failed', error);
      throw error;
    }
  }

  /**
   * Check if account exists and its login method
   */
  static async checkAccountExistence(email: string): Promise<{ exists: boolean; loginMethod?: 'GOOGLE' | 'PASSWORD' }> {
    try {
      const normalizedEmail = email.trim().toLowerCase();
      const user = await prisma.user.findUnique({
        where: { email: normalizedEmail },
        select: { id: true, passwordHash: true }
      });

      if (!user) {
        return { exists: false };
      }

      return {
        exists: true,
        loginMethod: user.passwordHash ? 'PASSWORD' : 'GOOGLE'
      };
    } catch (error) {
      logger.error('Check account existence failed', error);
      return { exists: false };
    }
  }

  /**
   * Register admin user
   */
  static async registerAdmin(data: RegisterRequest): Promise<{ user: UserProfile; tokens: AuthTokens }> {
    try {
      // Check if user already exists
      const existingUser = await prisma.user.findUnique({
        where: { email: data.email.toLowerCase() }
      });

      if (existingUser) {
        throw new ValidationError('User with this email already exists');
      }

      // Hash password with admin role optimization for faster login
      const passwordHash = await PasswordService.hashPassword(data.password, 'ADMIN');

      // Create admin user
      const user = await prisma.user.create({
        data: {
          email: data.email.toLowerCase(),
          passwordHash,
          firstName: data.firstName,
          lastName: data.lastName,
          phone: data.phone,
          country: data.country,
          role: UserRole.ADMIN, // Set as admin
          status: UserStatus.ACTIVE,
          subscriptionTier: SubscriptionTier.PREMIUM // Give admin premium access
        },
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          role: true,
          status: true,
          subscriptionTier: true,
          profileImage: true,
          phone: true,
          dateOfBirth: true,
          country: true,
          city: true,
          bio: true,
          preferences: true,
          lastLoginAt: true,
          lastActivityAt: true,
          emailVerifiedAt: true,
          socialAuthProvider: true,
          socialAuthId: true,
          profilePicture: true,
          currentLevel: true,
          createdAt: true,
          updatedAt: true
        }
      });

      // Generate tokens
      const tokenPayload: TokenPayload = {
        userId: user.id,
        email: user.email,
        role: user.role,
        subscriptionTier: user.subscriptionTier
      };

      const tokens = JWTService.generateTokens(tokenPayload);

      // Store refresh token
      await prisma.refreshToken.create({
        data: {
          token: tokens.refreshToken,
          userId: user.id,
          expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000) // 30 days
        }
      });

      logger.info('Admin user registered successfully', { userId: user.id, email: user.email });

      return {
        user: {
          ...(user as any),
          dateOfBirth: user.dateOfBirth || null,
          lastActivityAt: user.lastActivityAt || null,
          socialAuthProvider: user.socialAuthProvider || null,
          socialAuthId: user.socialAuthId || null,
          profilePicture: user.profilePicture || null,
          currentLevel: (user as any).currentLevel || 'A1',
          totalXP: (user as any).totalXP || 0,
          weeklyXP: (user as any).weeklyXP || 0,
          monthlyXP: (user as any).monthlyXP || 0
        },
        tokens
      };
    } catch (error) {
      logger.error('Admin registration failed', error);
      throw error;
    }
  }

  /**
   * Login user with performance monitoring
   */
  static async login(
    data: LoginRequest & { deviceId?: string; userAgent?: string; lang?: 'fr' | 'en' }
  ): Promise<{ user: UserProfile; tokens: AuthTokens }> {
    const startTime = Date.now();
    const lang = data.lang ?? 'fr';
    try {
      logger.info('Login attempt started', { email: data.email });

      // Find user by email
      const user = await prisma.user.findUnique({
        where: { email: data.email.toLowerCase() },
        include: {
          subscriptions: {
            where: { status: 'ACTIVE' },
            orderBy: { createdAt: 'desc' },
            take: 1
          }
        }
      });

      if (!user) {
        logger.warn('Login attempt with non-existent email', { email: data.email });
        throw new AuthenticationError(getAuthError('INVALID_CREDENTIALS', lang));
      }

      // Social-auth users: redirect them to Google login
      if (!user.passwordHash) {
        throw new AuthenticationError(getAuthError('SOCIAL_ACCOUNT_NO_PASSWORD', lang));
      }

      if (user.status === UserStatus.SUSPENDED) {
        logger.warn('Login attempt with suspended account', { userId: user.id });
        throw new AuthenticationError(getAuthError('ACCOUNT_SUSPENDED', lang));
      }
      if (user.status === UserStatus.INACTIVE) {
        logger.warn('Login attempt with inactive account', { userId: user.id });
        throw new AuthenticationError(getAuthError('ACCOUNT_INACTIVE', lang));
      }

      const isPasswordValid = await PasswordService.verifyPassword(data.password, user.passwordHash);
      if (!isPasswordValid) {
        logger.warn('Login attempt with invalid password', { userId: user.id });
        throw new AuthenticationError(getAuthError('INVALID_CREDENTIALS', lang));
      }

      // ── Device limit enforcement (anti-sharing) ─────────────────────────────
      await SessionService.enforceDeviceLimit(user.id, user.subscriptionTier, data.deviceId);

      // Update last login
      await prisma.user.update({
        where: { id: user.id },
        data: { lastLoginAt: new Date() }
      });

      // Generate tokens
      const tokenPayload: TokenPayload = {
        userId: user.id,
        email: user.email,
        role: user.role,
        subscriptionTier: user.subscriptionTier
      };
      const tokens = JWTService.generateTokens(tokenPayload);

      // Detect device type and store session with device fingerprint
      const deviceType = SessionService.detectDeviceType(data.userAgent);
      await prisma.refreshToken.create({
        data: {
          token: tokens.refreshToken,
          userId: user.id,
          expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
          deviceId: data.deviceId ?? null,
          userAgent: data.userAgent ?? null,
          deviceType,
          lastUsedAt: new Date()
        }
      });

      const { passwordHash, ...userProfile } = user;
      const totalTime = Date.now() - startTime;
      logger.info('User logged in successfully', {
        userId: user.id,
        email: user.email,
        role: user.role,
        deviceType,
        totalLoginTime: `${totalTime}ms`
      });

      return { user: userProfile, tokens };
    } catch (error: any) {
      const totalTime = Date.now() - startTime;
      logger.error('Login failed', { email: data.email, totalTime: `${totalTime}ms`, error: error.message });
      throw error;
    }
  }

  /**
   * Refresh access token
   * Caches active session data in Redis to handle 80K+ concurrent users
   */
  static async refreshToken(data: RefreshTokenRequest): Promise<AuthTokens> {
    try {
      // 1. First, verify the provided refresh token signature
      const decoded = JWTService.verifyRefreshToken(data.refreshToken) as any;

      // 2. Hash token for cache key
      const crypto = await import('crypto');
      const tokenHash = crypto.createHash('sha256').update(data.refreshToken).digest('hex');

      // 3. Fast Path: Check Redis for a cached valid session
      const cached = await SessionService.getCachedSession(tokenHash);
      if (cached) {
        // We know exactly who this is and that their DB token is valid
        const tokens = JWTService.generateTokens({
          userId: cached.userId,
          email: decoded.email, // from token payload
          role: cached.role as any,
          subscriptionTier: cached.subscriptionTier as any
        });
        return tokens;
      }

      // 4. Slow Path: Hits the database (Redis MISS or expired)
      const tokenRecord = await prisma.refreshToken.findUnique({
        where: { token: data.refreshToken },
        include: { user: true }
      });

      if (!tokenRecord) {
        logger.warn('Refresh token not found in database', { userId: decoded.userId });
        throw new AuthenticationError('Invalid refresh token');
      }

      if (tokenRecord.expiresAt < new Date()) {
        logger.warn('Refresh token expired', { userId: decoded.userId });
        await prisma.refreshToken.delete({ where: { id: tokenRecord.id } });
        throw new AuthenticationError('Refresh token expired');
      }

      const user = tokenRecord.user;

      if (user.status === UserStatus.SUSPENDED || user.status === UserStatus.INACTIVE) {
        logger.warn('Token refresh attempted with inactive account', { userId: user.id });
        await prisma.refreshToken.delete({ where: { id: tokenRecord.id } });
        throw new AuthenticationError('Account is suspended or inactive');
      }

      // 5. Success. Cache the session in Redis for subsequent requests (5 mins TTL)
      await SessionService.cacheSession(tokenHash, {
        userId: user.id,
        role: user.role,
        subscriptionTier: user.subscriptionTier
      }, 5 * 60 * 1000);

      // Update the lastUsedAt timestamp in DB (async, do not await to avoid blocking)
      prisma.refreshToken.update({
        where: { id: tokenRecord.id },
        data: { lastUsedAt: new Date() } as any
      }).catch(() => { });

      const tokens = JWTService.generateTokens({
        userId: user.id,
        email: user.email,
        role: user.role,
        subscriptionTier: user.subscriptionTier
      });

      logger.info('Token refreshed successfully', { userId: user.id });

      return tokens;
    } catch (error: any) {
      // Re-throw auth errors as-is (invalid/expired token, suspended account)
      if (error instanceof AuthenticationError) {
        logger.error('Token refresh auth failure', { error: error.message });
        throw error;
      }
      // All other errors (Prisma/DB timeout, Redis failure, network) are infrastructure errors.
      // Return 503 so the frontend knows NOT to log the user out.
      logger.error('Token refresh infrastructure failure', { error: error.message });
      throw new ServiceUnavailableError('Token refresh temporarily unavailable');
    }
  }

  /**
   * Logout user (invalidate refresh token + blacklist access token)
   */
  static async logout(refreshToken: string, accessToken?: string): Promise<void> {
    try {
      // Delete the refresh token from DB
      const deletedToken = await prisma.refreshToken.deleteMany({
        where: { token: refreshToken }
      });

      if (deletedToken.count === 0) {
        logger.warn('Attempted to logout with invalid refresh token');
      } else {
        logger.info('User logged out successfully');
      }

      // Blacklist the access token so it cannot be reused within its remaining 24h window.
      // We decode without verifying (signature already verified by middleware) to extract jti + exp.
      if (accessToken) {
        try {
          const decoded = JWTService.decodeToken(accessToken) as any;
          if (decoded?.jti && decoded?.exp) {
            const nowSec = Math.floor(Date.now() / 1000);
            const remainingTtlMs = Math.max((decoded.exp - nowSec) * 1000, 0);
            if (remainingTtlMs > 0) {
              await cacheService.blacklistJti(decoded.jti, remainingTtlMs);
              logger.info('Access token blacklisted on logout', {
                userId: decoded.userId,
                remainingTtlMs
              });
            }
          }
        } catch (blacklistErr: any) {
          // Non-fatal — refresh token is already deleted, user can't get new tokens
          logger.warn('Failed to blacklist access token on logout', { error: blacklistErr.message });
        }
      }
    } catch (error) {
      logger.error('Logout failed', error);
      throw error;
    }
  }

  /**
   * Logout from all devices (invalidate all refresh tokens for user)
   */
  static async logoutAll(userId: string): Promise<void> {
    try {
      await prisma.refreshToken.deleteMany({
        where: { userId }
      });

      logger.info('User logged out from all devices', { userId });
    } catch (error) {
      logger.error('Logout all failed', error);
      throw error;
    }
  }

  /**
   * Get user profile by ID
   */
  static async getUserProfile(userId: string): Promise<UserProfile> {
    const maxRetries = 3;
    let lastError: any;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        const user = await prisma.user.findUnique({
          where: { id: userId },
          include: {
            subscriptions: {
              where: { status: 'ACTIVE' },
              orderBy: { createdAt: 'desc' },
              take: 1
            }
          }
        });

        if (!user) {
          throw new NotFoundError('User not found');
        }

        // Remove password hash from response
        const { passwordHash, ...userProfile } = user;

        return userProfile;
      } catch (error: any) {
        lastError = error;

        // Check if it's a connection error that we should retry
        const isConnectionError = error?.code === 'P1001' ||
          error?.code === 'P1008' ||
          error?.message?.includes('Can\'t reach database server') ||
          error?.message?.includes('connection') ||
          error?.message?.includes('timeout');

        if (isConnectionError && attempt < maxRetries) {
          const delay = Math.min(1000 * Math.pow(2, attempt - 1), 5000); // Exponential backoff, max 5s
          logger.warn(`Database connection issue (attempt ${attempt}/${maxRetries}), retrying in ${delay}ms...`, error?.message);
          await new Promise(resolve => setTimeout(resolve, delay));

          // Try to reconnect
          try {
            await prisma.$connect();
          } catch (connectError) {
            // Ignore connection errors during retry
          }
          continue;
        }

        // For non-connection errors or final attempt, throw immediately
        if (!isConnectionError || attempt === maxRetries) {
          logger.error('Failed to get user profile', error);
          throw error;
        }
      }
    }

    // If we exhausted all retries, throw the last error
    logger.error('Failed to get user profile after retries', lastError);
    throw lastError;
  }

  /**
   * Update user activity timestamp
   */
  static async updateUserActivity(userId: string): Promise<void> {
    try {
      await prisma.user.update({
        where: { id: userId },
        data: {
          lastActivityAt: new Date()
        }
      });

      logger.debug('User activity updated', { userId });
    } catch (error) {
      logger.error('Failed to update user activity', error);
      // Don't throw error - this is a non-critical operation
    }
  }

  /**
   * Clean up expired refresh tokens
   */
  static async cleanupExpiredTokens(): Promise<void> {
    try {
      const result = await prisma.refreshToken.deleteMany({
        where: {
          expiresAt: {
            lt: new Date()
          }
        }
      });

      logger.info(`Cleaned up ${result.count} expired refresh tokens`);
    } catch (error) {
      logger.error('Failed to cleanup expired tokens', error);
    }
  }

  /**
   * Authenticate with Google OAuth
   */
  static async authenticateWithGoogle(idToken: string) {
    try {
      // In a real implementation, you would verify the Google ID token
      // For now, we'll simulate the verification process
      const googleUserInfo = await this.verifyGoogleToken(idToken);

      if (!googleUserInfo) {
        return {
          success: false,
          error: { message: 'Invalid Google token', code: 'INVALID_TOKEN' }
        };
      }

      // Check if user exists
      let user = await prisma.user.findUnique({
        where: { email: googleUserInfo.email }
      });

      if (!user) {
        // Create new user
        user = await prisma.user.create({
          data: {
            email: googleUserInfo.email,
            firstName: googleUserInfo.given_name || 'User',
            lastName: googleUserInfo.family_name || '',
            profileImage: googleUserInfo.picture,
            role: UserRole.STUDENT,
            status: UserStatus.ACTIVE,
            subscriptionTier: SubscriptionTier.FREE,
            emailVerifiedAt: new Date(), // Google accounts are pre-verified
            passwordHash: null // Social auth users don't need password
          }
        });
      } else {
        // Update existing user with Google info if needed
        if (!user.profileImage && googleUserInfo.picture) {
          user = await prisma.user.update({
            where: { id: user.id },
            data: {
              profileImage: googleUserInfo.picture,
              // socialAuthProvider: 'GOOGLE' // Field doesn't exist in current schema
            }
          });
        }
      }

      // Generate tokens
      const tokenPayload = {
        userId: user.id,
        email: user.email,
        role: user.role,
        subscriptionTier: user.subscriptionTier
      };
      const tokens = JWTService.generateTokens(tokenPayload);

      // Store refresh token
      await prisma.refreshToken.create({
        data: {
          token: tokens.refreshToken,
          userId: user.id,
          expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000) // 30 days
        }
      });

      // Remove password hash from response
      const { passwordHash, ...userResponse } = user;

      return {
        success: true,
        data: {
          user: userResponse,
          tokens
        }
      };
    } catch (error) {
      logger.error('Google authentication failed', error);
      return {
        success: false,
        error: { message: 'Google authentication failed', code: 'GOOGLE_AUTH_ERROR' }
      };
    }
  }

  // Apple and Facebook OAuth removed - only Email/Password and Google authentication supported
  // Methods authenticateWithApple, authenticateWithFacebook, verifyAppleToken, and verifyFacebookToken removed

  /**
   * Google OAuth authentication
   */
  static async googleAuth(data: {
    idToken: string;
    email: string;
    firstName: string;
    lastName: string;
    profileImage?: string;
    deviceId?: string;
  }): Promise<{
    success: boolean;
    user?: UserProfile;
    tokens?: AuthTokens;
    firebaseUid?: string;
    isNewUser?: boolean;
    error?: { message: string; code?: string };
  }> {
    try {
      const startedAt = Date.now();
      const normalizedEmail = data.email.trim().toLowerCase();
      // Verify Google ID token (simplified for now)
      const googleUser = await this.verifyGoogleToken(data.idToken);

      if (!googleUser || googleUser.email?.toLowerCase() !== normalizedEmail) {
        logger.warn('Google token verification failed', { email: data.email });
        return {
          success: false,
          error: {
            message: 'Invalid Google token',
            code: 'INVALID_TOKEN'
          }
        };
      }

      // Check if user already exists
      let user = await prisma.user.findUnique({
        where: { email: normalizedEmail },
        select: AuthService.authUserSelect
      });

      let isNewUser = false;

      if (!user) {
        const firstName = (data.firstName || '').trim() || 'User';
        const lastName = (data.lastName || '').trim() || '';
        // Create new user
        user = await prisma.user.create({
          data: {
            email: normalizedEmail,
            firstName,
            lastName,
            passwordHash: '', // No password for Google auth users
            role: UserRole.STUDENT, // Google auth is only for students
            status: UserStatus.ACTIVE,
            subscriptionTier: SubscriptionTier.FREE,
            profileImage: data.profileImage,
            emailVerifiedAt: new Date(), // Google accounts are pre-verified
            lastLoginAt: new Date()
          },
          select: AuthService.authUserSelect
        });

        isNewUser = true;
        logger.info('User registered successfully with Google', {
          userId: user.id,
          email: user.email
        });
      } else {
        // Update existing user's last login and profile image if provided
        user = await prisma.user.update({
          where: { id: user.id },
          data: {
            lastLoginAt: new Date(),
            ...(data.profileImage && { profileImage: data.profileImage })
          },
          select: AuthService.authUserSelect
        });

        logger.info('User logged in successfully with Google', {
          userId: user.id,
          email: user.email
        });
      }

      
      // ── Device limit enforcement ──────────────────────────────────────────
      try {
        await SessionService.enforceDeviceLimit(user.id, user.subscriptionTier, data.deviceId);
      } catch (limitError: any) {
         return {
            success: false,
            error: {
              message: limitError.message,
              code: limitError.code || 'SESSION_LIMIT_EXCEEDED'
            }
         };
      }

      // Allow users with other roles (ADMIN, MANAGER) to log in via Google 
      // but warn if they are not students using the student app.
      if (user.role !== UserRole.STUDENT) {
        logger.info('Non-student logged in via Google', {
          userId: user.id,
          role: user.role,
          email: user.email
        });
        // We no longer block them with INVALID_ROLE (400)
      }

      // Generate tokens
      const tokenPayload: TokenPayload = {
        userId: user.id,
        email: user.email,
        role: user.role,
        subscriptionTier: user.subscriptionTier
      };

      const accessToken = JWTService.generateAccessToken(tokenPayload);
      const refreshToken = JWTService.generateRefreshToken(tokenPayload);

      // Store refresh token with device tracking
      const deviceType = SessionService.detectDeviceType(data.deviceId ? undefined : undefined); // userAgent not easily accessible here, but let's at least store deviceId
      
      await prisma.refreshToken.create({
        data: {
          token: refreshToken,
          userId: user.id,
          expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000), // 30 days
          deviceId: data.deviceId ?? null,
          deviceType: 'OTHER', 
          lastUsedAt: new Date()
        }
      });

      logger.info('Google authentication pipeline completed', {
        userId: user.id,
        isNewUser,
        durationMs: Date.now() - startedAt
      });

      // Convert to UserProfile (exclude passwordHash)
      const { passwordHash, ...userProfile } = user as any;

      // Add missing fields that might be expected by UserProfile
      const completeUserProfile: UserProfile = {
        ...userProfile,
        dateOfBirth: userProfile.dateOfBirth || null,
        preferences: userProfile.preferences || null
      };

      return {
        success: true,
        user: completeUserProfile,
        tokens: { accessToken, refreshToken },
        firebaseUid: googleUser.uid, // Required for frontend silent re-auth
        isNewUser
      };

    } catch (error: any) {
      logger.error('Google authentication failed', error);
      return {
        success: false,
        error: {
          message: error.message || 'Google authentication failed',
          code: 'GOOGLE_AUTH_ERROR'
        }
      };
    }
  }

  /**
   * Verify Firebase ID token using Firebase Admin SDK
   */
  private static async verifyGoogleToken(idToken: string): Promise<any> {
    try {
      // Verify the Firebase ID token
      const decodedToken = await admin.auth().verifyIdToken(idToken);

      if (!decodedToken) {
        logger.warn('Firebase token verification failed: No decoded token');
        return null;
      }

      logger.info('Firebase token verified successfully', {
        email: decodedToken.email,
        emailVerified: decodedToken.email_verified,
        uid: decodedToken.uid
      });

      return {
        email: decodedToken.email,
        email_verified: decodedToken.email_verified,
        given_name: decodedToken.name?.split(' ')[0] || '',
        family_name: decodedToken.name?.split(' ').slice(1).join(' ') || '',
        picture: decodedToken.picture,
        uid: decodedToken.uid
      };
    } catch (error) {
      logger.error('Firebase token verification failed', error);
      return null;
    }
  }

  /**
   * Generate a 6-digit password reset code
   */
  private static generateResetCode(): string {
    return Math.floor(100000 + Math.random() * 900000).toString();
  }

  /**
   * Request password reset - generates code and sends via email or SMS
   */
  static async requestPasswordReset(data: { email?: string; phone?: string; method: 'email' | 'phone'; lang?: 'fr' | 'en' }): Promise<{ success: boolean; message?: string; error?: string }> {
    try {
      // Find user by email or phone
      let user;
      if (data.method === 'email' && data.email) {
        user = await prisma.user.findUnique({
          where: { email: data.email.toLowerCase() }
        });
      } else if (data.method === 'phone' && data.phone) {
        // Normalize phone number (remove spaces, dashes, etc.)
        const normalizedPhone = data.phone.replace(/[\s\-\(\)]/g, '');
        user = await prisma.user.findFirst({
          where: {
            phone: {
              contains: normalizedPhone
            }
          }
        });
      }

      // Don't reveal if user exists or not (security best practice)
      if (!user) {
        logger.warn('Password reset requested for non-existent user', {
          method: data.method,
          identifier: data.method === 'email' ? data.email : data.phone
        });
        return {
          success: false,
          error: data.method === 'email'
            ? 'Aucun compte n\'est associé à cet email. Créez un compte pour commencer.'
            : 'Aucun compte n\'est associé à ce numéro. Créez un compte pour commencer.'
        };
      }

      // Check if user has password (social auth users might not have password)
      if (!user.passwordHash) {
        return {
          success: false,
          error: 'This account does not have a password set. Please use social login.'
        };
      }

      // Generate 6-digit code
      const code = this.generateResetCode();
      const expiresAt = new Date();
      expiresAt.setMinutes(expiresAt.getMinutes() + 5); // 5 minutes expiration

      // Invalidate any existing reset tokens for this user
      await prisma.passwordResetToken.updateMany({
        where: {
          userId: user.id,
          used: false,
          expiresAt: {
            gt: new Date()
          }
        },
        data: {
          used: true
        }
      });

      // Create new reset token
      const resetToken = await prisma.passwordResetToken.create({
        data: {
          userId: user.id,
          code,
          email: data.method === 'email' ? data.email : null,
          phone: data.method === 'phone' ? data.phone : null,
          method: data.method,
          expiresAt
        }
      });

      // Send code via email or SMS
      if (data.method === 'email' && data.email) {
        try {
          await EmailService.sendPasswordResetCode({
            email: data.email,
            code,
            firstName: user.firstName,
            lang: data.lang || 'fr'
          });
        } catch (emailError: any) {
          logger.error('Failed to send password reset email', {
            userId: user.id,
            email: data.email,
            error: emailError?.message
          });
          throw new Error('Impossible d\'envoyer le code de réinitialisation. Réessayez dans quelques instants.');
        }
      } else if (data.method === 'phone' && data.phone) {
        const isFrench = data.lang !== 'en';
        const smsResult = isFrench
          ? await TwilioService.sendPasswordResetCode(data.phone, code, user.firstName)
          : await TwilioService.sendPasswordResetCodeEn(data.phone, code, user.firstName);

        if (!smsResult.success) {
          logger.error('Failed to send password reset SMS', {
            userId: user.id,
            phone: data.phone,
            error: smsResult.error
          });
          throw new Error('Impossible d\'envoyer le code par SMS. Réessayez dans quelques instants.');
        }
      }

      logger.info('Password reset code generated', {
        userId: user.id,
        method: data.method,
        expiresAt: resetToken.expiresAt
      });

      return {
        success: true,
        message: 'Code de réinitialisation envoyé avec succès.'
      };
    } catch (error: any) {
      logger.error('Failed to request password reset', {
        error: error.message,
        method: data.method
      });
      return {
        success: false,
        error: 'Failed to process password reset request'
      };
    }
  }

  /**
   * Verify password reset code
   */
  static async verifyPasswordResetCode(data: { code: string; email?: string; phone?: string; method: 'email' | 'phone' }): Promise<{ success: boolean; tokenId?: string; error?: string }> {
    try {
      // Find the reset token
      const whereClause: any = {
        code: data.code,
        used: false,
        expiresAt: {
          gt: new Date()
        },
        method: data.method
      };

      if (data.method === 'email' && data.email) {
        whereClause.email = data.email.toLowerCase();
      } else if (data.method === 'phone' && data.phone) {
        const normalizedPhone = data.phone.replace(/[\s\-\(\)]/g, '');
        whereClause.phone = {
          contains: normalizedPhone
        };
      }

      const resetToken = await prisma.passwordResetToken.findFirst({
        where: whereClause,
        orderBy: {
          createdAt: 'desc'
        }
      });

      if (!resetToken) {
        // Increment attempts for security tracking
        await prisma.passwordResetToken.updateMany({
          where: {
            code: data.code,
            used: false
          },
          data: {
            attempts: {
              increment: 1
            }
          }
        });

        return {
          success: false,
          error: 'Invalid or expired reset code'
        };
      }

      // Check if too many attempts
      if (resetToken.attempts >= 5) {
        await prisma.passwordResetToken.update({
          where: { id: resetToken.id },
          data: { used: true }
        });
        return {
          success: false,
          error: 'Too many failed attempts. Please request a new code.'
        };
      }

      logger.info('Password reset code verified', {
        tokenId: resetToken.id,
        userId: resetToken.userId
      });

      return {
        success: true,
        tokenId: resetToken.id
      };
    } catch (error: any) {
      logger.error('Failed to verify password reset code', {
        error: error.message
      });
      return {
        success: false,
        error: 'Failed to verify reset code'
      };
    }
  }

  /**
   * Reset password using verified code
   */
  static async resetPassword(data: { tokenId: string; newPassword: string }): Promise<{ success: boolean; message?: string; error?: string }> {
    try {
      // Find the reset token
      const resetToken = await prisma.passwordResetToken.findUnique({
        where: { id: data.tokenId },
        include: { user: true }
      });

      if (!resetToken) {
        return {
          success: false,
          error: 'Invalid reset token'
        };
      }

      if (resetToken.used) {
        return {
          success: false,
          error: 'This reset code has already been used'
        };
      }

      if (resetToken.expiresAt < new Date()) {
        return {
          success: false,
          error: 'Reset code has expired'
        };
      }

      // Validate new password
      const passwordValidation = PasswordService.validatePasswordStrength(data.newPassword);
      if (!passwordValidation.isValid) {
        return {
          success: false,
          error: `Password validation failed: ${passwordValidation.errors.join(', ')}`
        };
      }

      // Hash new password
      const passwordHash = await PasswordService.hashPassword(data.newPassword, resetToken.user.role);

      // Update user password
      await prisma.user.update({
        where: { id: resetToken.userId },
        data: { passwordHash }
      });

      // Mark reset token as used
      await prisma.passwordResetToken.update({
        where: { id: resetToken.id },
        data: { used: true }
      });

      // Invalidate all refresh tokens for security
      await prisma.refreshToken.deleteMany({
        where: { userId: resetToken.userId }
      });

      logger.info('Password reset successfully', {
        userId: resetToken.userId
      });

      return {
        success: true,
        message: 'Password has been reset successfully'
      };
    } catch (error: any) {
      logger.error('Failed to reset password', {
        error: error.message
      });
      return {
        success: false,
        error: 'Failed to reset password'
      };
    }
  }

  /**
   * Resend password reset code
   */
  static async resendPasswordResetCode(data: { email?: string; phone?: string; method: 'email' | 'phone'; lang?: 'fr' | 'en' }): Promise<{ success: boolean; message?: string; error?: string }> {
    // Rate limiting: Check if user requested reset in last 60 seconds
    const oneMinuteAgo = new Date(Date.now() - 60 * 1000);

    let recentRequest;
    if (data.method === 'email' && data.email) {
      recentRequest = await prisma.passwordResetToken.findFirst({
        where: {
          email: data.email.toLowerCase(),
          createdAt: {
            gte: oneMinuteAgo
          }
        }
      });
    } else if (data.method === 'phone' && data.phone) {
      const normalizedPhone = data.phone.replace(/[\s\-\(\)]/g, '');
      recentRequest = await prisma.passwordResetToken.findFirst({
        where: {
          phone: {
            contains: normalizedPhone
          },
          createdAt: {
            gte: oneMinuteAgo
          }
        }
      });
    }

    if (recentRequest) {
      return {
        success: false,
        error: 'Please wait 60 seconds before requesting a new code'
      };
    }

    // Reuse the same logic as requestPasswordReset
    return this.requestPasswordReset(data);
  }
}
