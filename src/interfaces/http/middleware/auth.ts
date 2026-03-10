import { Request, Response, NextFunction } from 'express';
import { JWTService } from '@shared/utils/jwt';
import { AuthenticationError, AuthorizationError } from '@interfaces/http/middleware/errorHandler';
import { UserRole, SubscriptionTier } from '@prisma/client';
import { JWTPayload } from '@shared/types';
import { logger } from '@shared/utils/logger';
import { cacheService } from '@domain/use-cases/CacheService';
import { SessionService } from '@domain/use-cases/SessionService';
import { getAuthError, detectLang } from '@shared/utils/authErrors';

// Extend Express Request interface to include user
declare global {
  namespace Express {
    interface Request {
      user?: JWTPayload;
      lang?: 'fr' | 'en'; // Detected language for bilingual responses
    }
  }
}

/**
 * Authentication middleware - verifies JWT token and enforces 30-min inactivity.
 */
export const authenticate = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const lang = detectLang(req.headers['accept-language']);
  req.lang = lang;

  try {
    const authHeader = req.headers.authorization;

    if (!authHeader) {
      res.status(401).json({ success: false, message: getAuthError('TOKEN_REQUIRED', lang) });
      return;
    }

    const token = authHeader.startsWith('Bearer ')
      ? authHeader.substring(7)
      : authHeader;

    if (!token || token === 'null' || token === 'undefined') {
      res.status(401).json({ success: false, message: getAuthError('TOKEN_REQUIRED', lang) });
      return;
    }

    // Verify and decode the token
    const decoded = JWTService.verifyAccessToken(token) as any;

    // Check if this token's jti has been blacklisted (e.g. user explicitly logged out)
    if (decoded.jti) {
      const isBlacklisted = await cacheService.isJtiBlacklisted(decoded.jti);
      if (isBlacklisted) {
        logger.warn('Rejected blacklisted JWT token', { userId: decoded.userId, jti: decoded.jti?.slice(0, 8) });
        res.status(401).json({ success: false, message: getAuthError('TOKEN_REVOKED', lang) });
        return;
      }
    }

    // ── 30-minute inactivity check ─────────────────────────────────────────
    const { inactive } = await SessionService.checkInactivity(decoded.userId);
    if (inactive) {
      // Blacklist the token and reject — session expired due to inactivity
      if (decoded.jti && decoded.exp) {
        const remainingMs = Math.max((decoded.exp - Math.floor(Date.now() / 1000)) * 1000, 0);
        if (remainingMs > 0) await cacheService.blacklistJti(decoded.jti, remainingMs);
      }
      logger.info('Session expired due to inactivity', { userId: decoded.userId });
      res.status(401).json({
        success: false,
        message: getAuthError('SESSION_EXPIRED_INACTIVITY', lang),
        code: 'SESSION_EXPIRED_INACTIVITY'
      });
      return;
    }

    // Record activity (current route) on every authenticated request
    const currentRoute = req.path ?? '/';
    await SessionService.recordActivity(decoded.userId, currentRoute).catch(() => { }); // non-fatal

    // Attach user info to request
    req.user = decoded;
    next();
  } catch (error) {
    logger.warn('Authentication failed', {
      error: error instanceof Error ? error.message : error,
      path: req.path,
      method: req.method
    });

    let message = getAuthError('TOKEN_REQUIRED', lang);
    if (error instanceof Error) {
      if (error.message.includes('expired')) {
        message = getAuthError('TOKEN_EXPIRED', lang);
      } else if (error.message.includes('invalid') || error.message.includes('revoked')) {
        message = getAuthError('TOKEN_INVALID', lang);
      }
    }

    res.status(401).json({ success: false, message });
  }
};

/**
 * Optional authentication middleware - doesn't throw error if no token
 */
export const optionalAuthenticate = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader) {
      return next();
    }

    const token = authHeader.startsWith('Bearer ')
      ? authHeader.substring(7)
      : authHeader;

    if (!token) {
      return next();
    }

    // Verify and decode the token
    const decoded = JWTService.verifyAccessToken(token) as any;

    // Skip blacklisted tokens silently (optional auth — just don't attach user)
    if (decoded.jti) {
      const isBlacklisted = await cacheService.isJtiBlacklisted(decoded.jti);
      if (isBlacklisted) {
        return next();
      }
    }

    req.user = decoded;
    next();
  } catch (error) {
    // Don't throw error for optional auth, just continue without user
    next();
  }
};

/**
 * Role-based authorization middleware
 */
export const authorize = (...allowedRoles: UserRole[]) => {
  return (req: Request, res: Response, next: NextFunction): void => {
    try {
      if (!req.user) {
        throw new AuthenticationError('Authentication required');
      }

      if (!allowedRoles.includes(req.user.role)) {
        throw new AuthorizationError(
          `Access denied. Required roles: ${allowedRoles.join(', ')}`
        );
      }

      logger.debug('User authorized', {
        userId: req.user.userId,
        role: req.user.role,
        allowedRoles
      });

      next();
    } catch (error) {
      next(error);
    }
  };
};

/**
 * Subscription tier authorization middleware
 */
export const requireSubscriptionTier = (...allowedTiers: SubscriptionTier[]) => {
  return (req: Request, res: Response, next: NextFunction): void => {
    try {
      if (!req.user) {
        throw new AuthenticationError('Authentication required');
      }

      if (!allowedTiers.includes(req.user.subscriptionTier)) {
        throw new AuthorizationError(
          `Subscription upgrade required. Required tiers: ${allowedTiers.join(', ')}`
        );
      }

      logger.debug('Subscription tier authorized', {
        userId: req.user.userId,
        subscriptionTier: req.user.subscriptionTier,
        allowedTiers
      });

      next();
    } catch (error) {
      next(error);
    }
  };
};

/**
 * Resource ownership authorization middleware
 */
export const authorizeResourceOwner = (resourceUserIdField: string = 'userId') => {
  return (req: Request, res: Response, next: NextFunction): void => {
    try {
      if (!req.user) {
        throw new AuthenticationError('Authentication required');
      }

      // Admin and senior managers can access any resource
      if (req.user.role === UserRole.ADMIN || req.user.role === UserRole.SENIOR_MANAGER) {
        return next();
      }

      // Get resource user ID from request params, body, or query
      const resourceUserId = req.params[resourceUserIdField] ||
        req.body[resourceUserIdField] ||
        req.query[resourceUserIdField];

      if (!resourceUserId) {
        throw new AuthorizationError('Resource user ID not found');
      }

      // Check if user owns the resource
      if (req.user.userId !== resourceUserId) {
        throw new AuthorizationError('Access denied. You can only access your own resources');
      }

      next();
    } catch (error) {
      next(error);
    }
  };
};

/**
 * Manager authorization middleware (Junior, Senior, or Admin)
 */
export const requireManager = authorize(
  UserRole.JUNIOR_MANAGER,
  UserRole.SENIOR_MANAGER,
  UserRole.ADMIN
);

/**
 * Senior manager authorization middleware (Senior or Admin)
 */
export const requireSeniorManager = authorize(
  UserRole.SENIOR_MANAGER,
  UserRole.ADMIN
);

/**
 * Admin authorization middleware
 */
export const requireAdmin = authorize(UserRole.ADMIN);

/**
 * Role requirement middleware - alias for authorize function
 */
export const requireRole = (roles: UserRole[]) => {
  return authorize(...roles);
};

/**
 * Premium subscription authorization middleware
 */
export const requirePremium = requireSubscriptionTier(
  SubscriptionTier.PREMIUM,
  SubscriptionTier.PRO
);

/**
 * Any paid subscription authorization middleware
 */
export const requirePaidSubscription = requireSubscriptionTier(
  SubscriptionTier.ESSENTIAL,
  SubscriptionTier.PREMIUM,
  SubscriptionTier.PRO
);
