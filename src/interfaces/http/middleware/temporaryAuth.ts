import { Request, Response, NextFunction } from 'express';
import { prisma } from '@/lib/prisma';
import TemporaryTokenService from '@domain/use-cases/TemporaryTokenService';

// Extend Request interface to include temporary auth data
declare global {
  namespace Express {
    interface Request {
      temporaryAuth?: {
        userId: string;
        simulationId: string;
        simulationType: 'voice' | 'immigration';
        isTemporary: boolean;
      };
    }
  }
}

/**
 * Middleware to handle temporary authentication for email links
 * This allows users to access simulations directly from email links without logging in
 */
export const temporaryAuthMiddleware = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    // Check if there's a temporary token in query parameters or x-token header ONLY
    // Do NOT check authorization header here - that's for regular JWT tokens
    const token = (req.query.token as string) || (req.headers['x-token'] as string);

    if (!token) {
      // No temporary token, proceed with normal authentication
      return next();
    }

    console.log('🔑 Temporary token detected, validating...');

    // Validate the temporary token
    const validation = await TemporaryTokenService.validateToken(token);

    if (!validation.isValid) {
      console.log('❌ Temporary token validation failed:', validation.error);
      return res.status(401).json({
        success: false,
        message: 'Invalid or expired access link',
        error: validation.error
      });
    }

    console.log('✅ Temporary token validated successfully');

    // Get user information
    const user = await prisma.user.findUnique({
      where: { id: validation.userId! },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        role: true,
        status: true,
        subscriptionTier: true
      }
    });

    if (!user || user.status !== 'ACTIVE') {
      console.log('❌ User not found or inactive');
      return res.status(401).json({
        success: false,
        message: 'User account not found or inactive'
      });
    }

    // Set temporary authentication data
    req.temporaryAuth = {
      userId: validation.userId!,
      simulationId: validation.simulationId!,
      simulationType: validation.simulationType!,
      isTemporary: true
    };

    // Set user data for compatibility with existing auth middleware
    req.user = {
      ...user,
      userId: user.id, // Add userId for compatibility
      iat: Math.floor(Date.now() / 1000), // Current timestamp
      exp: Math.floor(Date.now() / 1000) + 7200 // 2 hours from now
    };

    console.log(`🎯 Temporary access granted for ${validation.simulationType} simulation ${validation.simulationId}`);

    // NE PAS invalider le token immédiatement - il reste valide pour toute la simulation
    // Le token sera invalidé uniquement après la fin de la simulation ou expiration
    // await TemporaryTokenService.invalidateToken(token);

    next();
  } catch (error) {
    console.error('Error in temporary auth middleware:', error);
    res.status(500).json({
      success: false,
      message: 'Authentication error'
    });
  }
};

/**
 * Middleware to check if user has access to specific simulation
 * Works with both regular auth and temporary auth
 */
export const simulationAccessMiddleware = (simulationType: 'voice' | 'immigration') => {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const simulationId = req.params.id || req.params.simulationId;

      if (!simulationId) {
        return res.status(400).json({
          success: false,
          message: 'Simulation ID is required'
        });
      }

      let userId: string;
      let hasAccess = false;

      // Check if using temporary auth
      if (req.temporaryAuth) {
        userId = req.temporaryAuth.userId;

        // For temporary auth, verify the simulation matches the token
        if (req.temporaryAuth.simulationId === simulationId &&
          req.temporaryAuth.simulationType === simulationType) {
          hasAccess = true;
        }
      } else if (req.user) {
        // Regular authentication - check both id and userId fields
        userId = (req.user as any).userId || req.user.id;
        if (!userId) {
          return res.status(401).json({
            success: false,
            message: 'User ID not found in token'
          });
        }
        hasAccess = true; // Will be verified below
      } else {
        return res.status(401).json({
          success: false,
          message: 'Authentication required'
        });
      }

      // CRITICAL: Never query database if userId is undefined/null
      if (!userId || typeof userId !== 'string') {
        console.error('❌ CRITICAL: userId is undefined/null in simulationAccessMiddleware', {
          simulationId,
          hasTemporaryAuth: !!req.temporaryAuth,
          hasUser: !!req.user,
          userKeys: req.user ? Object.keys(req.user) : [],
          temporaryAuthKeys: req.temporaryAuth ? Object.keys(req.temporaryAuth) : []
        });
        return res.status(401).json({
          success: false,
          code: 'UNAUTHENTICATED',
          message: 'User ID not found in authentication token'
        });
      }

      // Verify simulation exists and belongs to user
      if (hasAccess) {
        let simulation;

        try {
          if (simulationType === 'voice') {
            simulation = await prisma.voiceSimulation.findFirst({
              where: { id: simulationId, userId }
            });
          } else if (simulationType === 'immigration') {
            simulation = await prisma.immigrationSimulation.findFirst({
              where: { id: simulationId, userId }
            });
          }
        } catch (dbError: any) {
          console.error('❌ Database error in simulationAccessMiddleware:', {
            error: dbError?.message,
            code: dbError?.code,
            simulationId,
            userId,
            simulationType
          });
          return res.status(500).json({
            success: false,
            code: 'DATABASE_ERROR',
            message: 'Database error while verifying simulation access',
            details: process.env.NODE_ENV === 'development' ? dbError?.message : undefined
          });
        }

        if (!simulation) {
          console.warn('⚠️ Simulation not found or access denied', {
            simulationId,
            userId,
            simulationType
          });
          return res.status(404).json({
            success: false,
            code: 'SIMULATION_NOT_FOUND',
            message: 'Simulation not found or you do not have access to it'
          });
        }

        // ACCESS CONTROL LOGIC:
        // 1. Check if simulation is completed - if yes, deny access 2 minutes after end
        // 2. Check if simulation is accessible (5 minutes before start)
        const now = new Date();

        // Extract scheduledDate - for immigration simulations, it's stored in personalInfo JSON
        let scheduledDate: Date | null = null;
        if (simulationType === 'voice') {
          // Voice simulations have scheduledDate as a direct field
          scheduledDate = (simulation as any).scheduledDate ? new Date((simulation as any).scheduledDate) : null;
        } else if (simulationType === 'immigration') {
          // Immigration simulations store scheduledDate in personalInfo JSON
          try {
            const personalInfo = (simulation as any).personalInfo;
            const personalInfoParsed = typeof personalInfo === 'string' ? JSON.parse(personalInfo) : (personalInfo || {});
            if (personalInfoParsed.scheduledDate) {
              scheduledDate = new Date(personalInfoParsed.scheduledDate);
            }
          } catch (e) {
            console.warn('Failed to parse personalInfo for scheduledDate in middleware:', e);
          }
        }

        // Fallback to createdAt + 5 minutes if no scheduledDate found
        if (!scheduledDate) {
          const createdAt = (simulation as any).createdAt ? new Date((simulation as any).createdAt) : now;
          scheduledDate = new Date(createdAt.getTime() + 5 * 60 * 1000); // 5 minutes after creation
        }

        const durationInSeconds = (simulation as any).duration || 300; // 5 minutes default
        const estimatedEndTime = new Date(scheduledDate.getTime() + durationInSeconds * 1000);

        // Check if simulation is completed
        // Access restriction removed: Users can access their results indefinitely
        // Previous logic restricted access 2 minutes after completion

        // Allow immediate access to simulations - no time restrictions
        // Users can access simulations as soon as they are created
      }

      if (!hasAccess) {
        return res.status(403).json({
          success: false,
          message: 'Access denied to this simulation'
        });
      }

      next();
    } catch (error: any) {
      // Log the ACTUAL error with full details
      console.error('❌ Error in simulation access middleware:', {
        error: error?.message,
        stack: error?.stack,
        code: error?.code,
        name: error?.name,
        simulationId: req.params.id || req.params.simulationId,
        userId: (req.user as any)?.userId || (req.user as any)?.id || req.temporaryAuth?.userId,
        hasUser: !!req.user,
        hasTemporaryAuth: !!req.temporaryAuth,
        path: req.path,
        method: req.method
      });

      // Return appropriate status code based on error type
      if (error?.code === 'P1001' || error?.message?.includes('Can\'t reach database')) {
        return res.status(503).json({
          success: false,
          code: 'DATABASE_UNAVAILABLE',
          message: 'Database connection error. Please try again later.'
        });
      }

      if (error?.code === 'P2002' || error?.message?.includes('Unique constraint')) {
        return res.status(409).json({
          success: false,
          code: 'CONFLICT',
          message: 'Simulation conflict detected'
        });
      }

      // Generic server error - but with better message
      return res.status(500).json({
        success: false,
        code: 'SIMULATION_ACCESS_INTERNAL_ERROR',
        message: 'Internal server error while verifying simulation access',
        details: process.env.NODE_ENV === 'development' ? error?.message : undefined
      });
    }
  };
};

/**
 * Combined middleware that handles both temporary auth and simulation access
 * If no temporary token, falls back to regular authentication
 */
export const temporaryOrRegularAuth = (simulationType: 'voice' | 'immigration') => {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      // Check if there's a temporary token in query or x-token header (NOT authorization header)
      const tempToken = (req.query.token as string) || (req.headers['x-token'] as string);

      if (tempToken) {
        // Try temporary auth first
        await temporaryAuthMiddleware(req, res, async () => {
          // If temporary auth succeeded, proceed with simulation access check
          if (req.user || req.temporaryAuth) {
            await simulationAccessMiddleware(simulationType)(req, res, next);
          } else {
            // Temporary token was invalid, try regular auth
            const { authenticate } = await import('@interfaces/http/middleware/auth');
            authenticate(req, res, () => {
              // Verify user was set by authenticate middleware
              if (!req.user) {
                console.error('❌ Authentication failed - req.user not set after authenticate middleware');
                return res.status(401).json({
                  success: false,
                  code: 'UNAUTHENTICATED',
                  message: 'Authentication failed'
                });
              }
              // After authentication succeeds, proceed with simulation access check
              simulationAccessMiddleware(simulationType)(req, res, next);
            });
          }
        });
      } else {
        // No temporary token, use regular authentication (JWT from Authorization header)
        const { authenticate } = await import('@interfaces/http/middleware/auth');
        authenticate(req, res, () => {
          // Verify user was set by authenticate middleware
          if (!req.user) {
            console.error('❌ Authentication failed - req.user not set after authenticate middleware', {
              path: req.path,
              hasAuthHeader: !!req.headers.authorization,
              authHeaderPreview: req.headers.authorization?.substring(0, 30)
            });
            return res.status(401).json({
              success: false,
              code: 'UNAUTHENTICATED',
              message: 'Authentication required. Please log in.'
            });
          }

          // Log successful auth for debugging
          console.log('✅ Authentication successful in temporaryOrRegularAuth', {
            userId: (req.user as any)?.userId || (req.user as any)?.id,
            simulationId: req.params.simulationId || req.params.id,
            path: req.path
          });

          // After authentication succeeds, proceed with simulation access check
          simulationAccessMiddleware(simulationType)(req, res, next);
        });
      }
    } catch (error: any) {
      console.error('❌ Error in temporaryOrRegularAuth middleware:', {
        error: error?.message,
        stack: error?.stack,
        path: req.path,
        method: req.method
      });
      return res.status(500).json({
        success: false,
        code: 'AUTH_MIDDLEWARE_ERROR',
        message: 'Authentication middleware error',
        details: process.env.NODE_ENV === 'development' ? error?.message : undefined
      });
    }
  };
};
