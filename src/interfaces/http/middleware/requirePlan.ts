import { Request, Response, NextFunction } from 'express';
import { prisma } from '@infrastructure/prisma/connection';
import { SubscriptionTier } from '@prisma/client';
import { UsageTracker, QuotaCategory } from '@domain/use-cases/subscriptions/UsageTracker';
import { AuthorizationError } from './errorHandler';

/**
 * Middleware: Requires the user to have a minimum subscription tier.
 * Note: Tiers are generally ordered FREE < ESSENTIAL < PREMIUM < PRO
 */
const tierValues: Record<SubscriptionTier, number> = {
    FREE: 0,
    ESSENTIAL: 1,
    PREMIUM: 2,
    PRO: 3
};

export const requireMinimumTier = (requiredTier: SubscriptionTier) => {
    return async (req: Request, res: Response, next: NextFunction) => {
        try {
            const user = req.user as { id: string, subscriptionTier: SubscriptionTier };

            if (!user) {
                throw new AuthorizationError('Authentication required');
            }

            // Re-fetch user to get latest tier, in case of recent changes
            const dbUser = await prisma.user.findUnique({
                where: { id: user.id },
                select: { subscriptionTier: true }
            });

            if (!dbUser) {
                throw new AuthorizationError('User not found');
            }

            const userTierValue = tierValues[dbUser.subscriptionTier] || 0;
            const requiredTierValue = tierValues[requiredTier] || 0;

            if (userTierValue < requiredTierValue) {
                return res.status(403).json({
                    success: false,
                    error: {
                        code: 'TIER_REQUIRED',
                        message: `Ce contenu nécessite un abonnement ${requiredTier} ou supérieur.`,
                        required: requiredTier,
                        current: dbUser.subscriptionTier
                    }
                });
            }

            next();
        } catch (error) {
            next(error);
        }
    };
};

/**
 * Middleware: Enforces per-plan quotas before starting a simulation or test
 */
export const requireQuota = (category: QuotaCategory) => {
    return async (req: Request, res: Response, next: NextFunction) => {
        try {
            const user = req.user as { id: string };

            if (!user) {
                throw new AuthorizationError('Authentication required');
            }

            // Check and increment quota
            const hasQuota = await UsageTracker.checkAndIncrement(user.id, category);

            if (!hasQuota) {
                // Fetch specific limit to return highly contextual error
                const dbUser = await prisma.user.findUnique({
                    where: { id: user.id },
                    select: { subscriptionTier: true }
                });

                const limit = await UsageTracker.getPlanLimit(dbUser?.subscriptionTier as SubscriptionTier || 'FREE', category);

                return res.status(403).json({
                    success: false,
                    error: {
                        code: 'QUOTA_EXCEEDED',
                        message: `Vous avez atteint votre limite mensuelle de ${limit} ${category.toLowerCase().replace('_', ' ')}s pour le statut ${dbUser?.subscriptionTier}. Veuillez passer au plan supérieur.`,
                        category,
                        limit
                    }
                });
            }

            // Has quota, increment was handled internally by UsageTracker
            next();
        } catch (error) {
            next(error);
        }
    };
};
