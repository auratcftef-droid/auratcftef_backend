import { Request, Response, NextFunction } from 'express';
import { AuthService } from '@domain/use-cases/AuthService';
import { asyncHandler } from '@interfaces/http/middleware/errorHandler';
import { ApiResponse, LoginRequest, RegisterRequest, RefreshTokenRequest } from '@shared/types';
import { logger } from '@shared/utils/logger';
import '@interfaces/http/middleware/auth'; // Import to extend Request interface

export class AuthController {
  /**
   * Register a new user
   */
  static register = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const registerData: RegisterRequest = req.body;

    const result = await AuthService.register(registerData);

    const response: ApiResponse = {
      success: true,
      message: result.message
    };

    logger.info('Registration request processed (Blind)', {
      userId: result.userId,
      email: result.email
    });

    // We return 201 for consistency but hide whether the user was actually created or already existed
    res.status(201).json(response);
  });

  /**
   * Check if account exists
   */
  static checkAccount = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { email } = req.query;
    if (!email || typeof email !== 'string') {
      res.status(400).json({ success: false, message: 'Email is required' });
      return;
    }

    const result = await AuthService.checkAccountExistence(email);
    res.status(200).json({
      success: true,
      data: result
    });
  });

  /**
   * Register a new admin user
   */
  static registerAdmin = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const registerData: RegisterRequest = req.body;

    const result = await AuthService.registerAdmin(registerData);

    const response: ApiResponse = {
      success: true,
      data: {
        user: result.user,
        tokens: result.tokens
      },
      message: 'Admin user registered successfully'
    };

    logger.info('Admin registration successful', {
      userId: result.user.id,
      email: result.user.email
    });

    res.status(201).json(response);
  });

  /**
   * Login user
   */
  static login = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const loginData: LoginRequest = req.body;
    
    // Extract device ID and language from headers if available
    const deviceId = (req.headers['x-device-id'] as string) || (req.body as any).deviceId;
    const lang = (req.headers['x-lang'] as string) || (req.body as any).lang || 'fr';

    const result = await AuthService.login({ 
      ...loginData, 
      deviceId,
      lang: lang as any
    });


    const response: ApiResponse = {
      success: true,
      data: {
        user: result.user,
        tokens: result.tokens
      },
      message: 'Login successful'
    };

    logger.info('User login successful', {
      userId: result.user.id,
      email: result.user.email
    });

    res.status(200).json(response);
  });

  /**
   * Refresh access token
   */
  static refreshToken = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const refreshData: RefreshTokenRequest = req.body;

    const tokens = await AuthService.refreshToken(refreshData);

    const response: ApiResponse = {
      success: true,
      data: { tokens },
      message: 'Token refreshed successfully'
    };

    res.status(200).json(response);
  });

  /**
   * Logout user
   */
  static logout = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { refreshToken } = req.body;

    // Extract access token from Authorization header so we can blacklist it immediately.
    // This prevents a stolen token from being usable for its remaining 24h window.
    const authHeader = req.headers.authorization;
    const accessToken = authHeader?.startsWith('Bearer ')
      ? authHeader.substring(7)
      : undefined;

    if (refreshToken) {
      await AuthService.logout(refreshToken, accessToken);
    }

    const response: ApiResponse = {
      success: true,
      message: 'Logout successful'
    };

    res.status(200).json(response);
  });

  /**
   * Logout from all devices
   */
  static logoutAll = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const userId = req.user?.userId;

    if (!userId) {
      res.status(401).json({
        success: false,
        error: { message: 'Authentication required' }
      });
      return;
    }

    await AuthService.logoutAll(userId);

    const response: ApiResponse = {
      success: true,
      message: 'Logged out from all devices successfully'
    };

    res.status(200).json(response);
  });

  /**
   * Get all active sessions for the current user
   */
  static getSessions = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const userId = req.user?.userId || req.user?.id;
    if (!userId) {
      res.status(401).json({ success: false, message: 'Authentication required' });
      return;
    }

    const { SessionService } = await import('@domain/use-cases/SessionService');
    const sessions = await SessionService.getUserSessions(userId);

    res.status(200).json({
      success: true,
      data: { sessions },
      message: 'Sessions retrieved successfully'
    });
  });

  /**
   * Revoke a specific session (device)
   */
  static revokeSession = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const userId = req.user?.userId || req.user?.id;
    const { sessionId } = req.params;

    if (!userId) {
      res.status(401).json({ success: false, message: 'Authentication required' });
      return;
    }

    const { SessionService } = await import('@domain/use-cases/SessionService');
    const revoked = await SessionService.revokeSession(userId, sessionId);

    if (!revoked) {
      res.status(404).json({ success: false, message: 'Session not found or already revoked' });
      return;
    }

    res.status(200).json({
      success: true,
      message: 'Session revoked successfully'
    });
  });

  /**
   * Silent check for Google auth (and general session validation)
   */
  static silentCheck = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const authHeader = req.headers.authorization;
    if (!authHeader) {
      res.status(401).json({ success: false, message: 'Authentication required' });
      return;
    }

    // Since this hits the JWT verification middleware, if it gets here, the token is valid.
    // We just return a success response so the frontend knows the session is still active.
    res.status(200).json({
      success: true,
      message: 'Session is active'
    });
  });

  /**
   * Get current user profile
   */
  static getProfile = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = req.user?.userId || req.user?.id;

      if (!userId) {
        res.status(401).json({
          success: false,
          error: { message: 'Authentication required' }
        });
        return;
      }

      const user = await AuthService.getUserProfile(userId);

      const response: ApiResponse = {
        success: true,
        data: { user },
        message: 'Profile retrieved successfully'
      };

      res.status(200).json(response);
    } catch (error: any) {
      console.error('❌ Error in getProfile:', {
        error: error?.message,
        stack: error?.stack,
        code: error?.code,
        userId: req.user?.userId || req.user?.id
      });

      const isConnectionIssue =
        error?.code === 'P1001' ||
        error?.code === 'P1008' ||
        error?.code === 'P2024' ||
        error?.message?.includes("Can't reach database server") ||
        error?.message?.toLowerCase?.().includes('timeout') ||
        error?.message?.toLowerCase?.().includes('econnrefused');

      if (isConnectionIssue) {
        res.setHeader('Retry-After', '5');
      }

      res.status(isConnectionIssue ? 503 : 500).json({
        success: false,
        error: {
          message: isConnectionIssue
            ? 'Service temporarily unavailable: unable to reach the database.'
            : (error?.message || 'Failed to retrieve profile'),
          code: isConnectionIssue ? 'DATABASE_UNREACHABLE' : undefined,
          details: process.env.NODE_ENV === 'development' ? error?.stack : undefined
        }
      });
    }
  });

  /**
   * Verify token (for frontend to check if token is still valid)
   */
  static verifyToken = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    // If we reach here, the token is valid (middleware already verified it)
    const response: ApiResponse = {
      success: true,
      data: {
        user: req.user,
        isValid: true
      },
      message: 'Token is valid'
    };

    res.status(200).json(response);
  });

  /**
   * Update user activity timestamp
   */
  static updateActivity = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const userId = req.user?.userId;

    if (!userId) {
      res.status(401).json({
        success: false,
        error: { message: 'Authentication required' }
      });
      return;
    }

    await AuthService.updateUserActivity(userId);

    const response: ApiResponse = {
      success: true,
      data: { lastActivityAt: new Date() },
      message: 'Activity updated successfully'
    };

    res.status(200).json(response);
  });



  // Apple and Facebook OAuth removed - only Email/Password and Google authentication supported


  /**
   * Google OAuth authentication
   */
  static googleAuth = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { idToken, email, firstName, lastName, profileImage } = req.body;
    const deviceId = (req.headers['x-device-id'] as string) || (req.body as any).deviceId;

    const result = await AuthService.googleAuth({
      idToken,
      email,
      firstName,
      lastName,
      profileImage,
      deviceId
    });


    if (result.success) {
      const response: ApiResponse = {
        success: true,
        data: {
          user: result.user,
          tokens: result.tokens
        },
        message: result.isNewUser ? 'User registered successfully with Google' : 'User logged in successfully with Google'
      };

      logger.info('Google authentication successful', {
        userId: result.user?.id,
        email: result.user?.email,
        isNewUser: result.isNewUser
      });

      res.status(result.isNewUser ? 201 : 200).json(response);
    } else {
      const response: ApiResponse = {
        success: false,
        error: result.error
      };
      res.status(400).json(response);
    }
  });

  /**
   * Health check for auth service
   */
  static healthCheck = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const response: ApiResponse = {
      success: true,
      data: {
        service: 'auth',
        status: 'healthy',
        timestamp: new Date().toISOString()
      },
      message: 'Auth service is healthy'
    };

    res.status(200).json(response);
  });

  /**
   * Request password reset
   */
  static forgotPassword = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { method, email, phone, lang } = req.body;

    const result = await AuthService.requestPasswordReset({
      method,
      email,
      phone,
      lang: lang || 'fr'
    });

    if (result.success) {
      const response: ApiResponse = {
        success: true,
        message: result.message || 'Password reset code sent successfully'
      };
      res.status(200).json(response);
    } else {
      const response: ApiResponse = {
        success: false,
        error: { message: result.error || 'Failed to send password reset code' }
      };
      res.status(400).json(response);
    }
  });

  /**
   * Verify password reset code
   */
  static verifyResetCode = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { code, method, email, phone } = req.body;

    const result = await AuthService.verifyPasswordResetCode({
      code,
      method,
      email,
      phone
    });

    if (result.success && result.tokenId) {
      const response: ApiResponse = {
        success: true,
        data: {
          tokenId: result.tokenId
        },
        message: 'Reset code verified successfully'
      };
      res.status(200).json(response);
    } else {
      const response: ApiResponse = {
        success: false,
        error: { message: result.error || 'Invalid or expired reset code' }
      };
      res.status(400).json(response);
    }
  });

  /**
   * Reset password
   */
  static resetPassword = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { tokenId, newPassword } = req.body;

    const result = await AuthService.resetPassword({
      tokenId,
      newPassword
    });

    if (result.success) {
      const response: ApiResponse = {
        success: true,
        message: result.message || 'Password reset successfully'
      };
      res.status(200).json(response);
    } else {
      const response: ApiResponse = {
        success: false,
        error: { message: result.error || 'Failed to reset password' }
      };
      res.status(400).json(response);
    }
  });

  /**
   * Resend password reset code
   */
  static resendResetCode = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { method, email, phone, lang } = req.body;

    const result = await AuthService.resendPasswordResetCode({
      method,
      email,
      phone,
      lang: lang || 'fr'
    });

    if (result.success) {
      const response: ApiResponse = {
        success: true,
        message: result.message || 'Reset code resent successfully'
      };
      res.status(200).json(response);
    } else {
      const response: ApiResponse = {
        success: false,
        error: { message: result.error || 'Failed to resend reset code' }
      };
      res.status(400).json(response);
    }
  });
}
