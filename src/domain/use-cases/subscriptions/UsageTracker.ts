import { prisma } from '@infrastructure/prisma/connection';
import { SubscriptionTier } from '@prisma/client';
import { logger } from '@shared/utils/logger';
import { cacheService } from '@domain/use-cases/CacheService';
import { SubscriptionService } from '@domain/use-cases/SubscriptionService';
import cron from 'node-cron';

export type QuotaCategory = 'VOICE' | 'IMMIGRATION' | 'TCF_TEF' | 'TEST' | 'LIVE_SESSION' | 'AI_MESSAGE';

export class UsageTracker {
    /**
     * Initializes cron jobs for subscription quota resets
     */
    static initializeCronJobs() {
        // Run daily at midnight to check for and apply any pending quota resets
        cron.schedule('0 0 * * *', async () => {
            logger.info('Running daily quota reset check cron job...');
            try {
                const now = new Date();

                // For Prisma types we need to be careful with custom fields not yet in types
                // We do a raw query or a findMany if the field was properly typed.
                // Since monthlyResetDate works in where clauses for some reason but throws type errors elsewhere:
                const usersToReset = await (prisma.user as any).findMany({
                    where: {
                        monthlyResetDate: {
                            lte: now
                        }
                    },
                    select: { id: true }
                });

                if (usersToReset.length === 0) {
                    logger.debug('No users found requiring quota reset today.');
                    return;
                }

                logger.info(`Found ${usersToReset.length} users requiring quota reset. Applying resets...`);

                // Update users in batch
                for (const user of usersToReset) {
                    await prisma.user.update({
                        where: { id: user.id },
                        data: {
                            monthlyVoiceSims: 0,
                            monthlyImmSims: 0,
                            monthlyTcfTefSims: 0,
                            monthlyTests: 0,
                            monthlyLiveSessions: 0,
                            monthlyAiMessages: 0,
                            monthlyResetDate: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000)
                        } as any
                    });
                }

                logger.info('Daily quota reset completed successfully.');
            } catch (error) {
                logger.error('Error during daily quota reset cron job:', error);
            }
        });
    }

    /**
     * Automatically resets monthly counters on the 1st of the month or 30 days later
     * (For simplicity, we reset if it's been more than 30 days since the last reset)
     */
    static async checkAndResetMonthlyCounters(userId: string): Promise<void> {
        const user = await prisma.user.findUnique({
            where: { id: userId },
            select: { monthlyResetDate: true }
        });

        if (!user) return;

        const anyUser = user as any;
        if (!anyUser.monthlyResetDate) {
            // First time tracking usage, initialize reset date to 1 month from now
            await prisma.user.update({
                where: { id: userId },
                data: {
                    monthlyResetDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
                }
            });
            return;
        }

        const now = new Date();
        // Reset if current date is past the monthlyResetDate
        if (now > anyUser.monthlyResetDate) {
            await prisma.user.update({
                where: { id: userId },
                data: {
                    monthlyVoiceSims: 0,
                    monthlyImmSims: 0,
                    monthlyTcfTefSims: 0,
                    monthlyTests: 0,
                    monthlyLiveSessions: 0,
                    monthlyAiMessages: 0,
                    monthlyResetDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
                } as any
            });
            logger.info(`Reset monthly quota counters for user ${userId}`);
        }
    }

    /**
     * Gets the maximum limit for a specific category based on the user's tier
     */
    static async getPlanLimit(tier: SubscriptionTier, category: QuotaCategory): Promise<number | null> {
        // Use SubscriptionService as single source of truth for plan limits
        const plans = await SubscriptionService.getSubscriptionPlans();
        const plan = plans.find((p: any) => p.tier === tier);

        if (!plan) return 0;

        const p = plan as any;
        switch (category) {
            case 'VOICE': return p.maxVoiceSims === -1 ? null : (p.maxVoiceSims ?? 0);
            case 'IMMIGRATION': return p.maxImmSims === -1 ? null : (p.maxImmSims ?? 0);
            case 'TCF_TEF': return p.maxTcfTefSims === -1 ? null : (p.maxTcfTefSims ?? 0);
            case 'TEST': return p.maxTests === -1 ? null : (p.maxTests ?? 0);
            case 'LIVE_SESSION': return p.maxLiveSessions === -1 ? null : (p.maxLiveSessions ?? 0);
            case 'AI_MESSAGE': return p.maxAiMessages === -1 ? null : (p.maxAiMessages ?? 0);
            default: return 0;
        }
    }

    /**
     * Checks if user has quota remaining and increments the counter
     * Throws an error if quota is exceeded
     */
    static async checkAndIncrement(userId: string, category: QuotaCategory): Promise<boolean> {
        try {
            await this.checkAndResetMonthlyCounters(userId);

            const user = await prisma.user.findUnique({
                where: { id: userId },
                select: {
                    subscriptionTier: true,
                    monthlyVoiceSims: true,
                    monthlyImmSims: true,
                    monthlyTcfTefSims: true,
                    monthlyTests: true,
                    monthlyLiveSessions: true
                }
            });

            if (!user) throw new Error('User not found');

            // Admin or internal bypass
            if (user.subscriptionTier === 'PRO' && category === 'LIVE_SESSION') {
                // Just an optimization: Pro might have 99999 limit
                return true;
            }

            const limit = await this.getPlanLimit(user.subscriptionTier, category);

            // If limit is null or very large, treat as unlimited
            if (limit === null || limit >= 99999) return true;

            // Check current usage
            let currentUsage = 0;
            const u = user as any;
            switch (category) {
                case 'VOICE': currentUsage = u.monthlyVoiceSims || 0; break;
                case 'IMMIGRATION': currentUsage = u.monthlyImmSims || 0; break;
                case 'TCF_TEF': currentUsage = u.monthlyTcfTefSims || 0; break;
                case 'TEST': currentUsage = u.monthlyTests || 0; break;
                case 'LIVE_SESSION': currentUsage = u.monthlyLiveSessions || 0; break;
                case 'AI_MESSAGE': currentUsage = u.monthlyAiMessages || 0; break;
            }

            if (currentUsage >= limit) {
                logger.warn(`Quota exceeded for ${userId} in ${category}. Limit: ${limit}`);
                return false; // Tells caller to reject request
            }

            // Increment usage
            const updateData: any = {};
            switch (category) {
                case 'VOICE': updateData.monthlyVoiceSims = { increment: 1 }; break;
                case 'IMMIGRATION': updateData.monthlyImmSims = { increment: 1 }; break;
                case 'TCF_TEF': updateData.monthlyTcfTefSims = { increment: 1 }; break;
                case 'TEST': updateData.monthlyTests = { increment: 1 }; break;
                case 'LIVE_SESSION': updateData.monthlyLiveSessions = { increment: 1 }; break;
                case 'AI_MESSAGE': updateData.monthlyAiMessages = { increment: 1 }; break;
            }

            await prisma.user.update({
                where: { id: userId },
                data: updateData
            });

            // Invalidate cached usage summary and dashboard data
            await cacheService.delete(`usage:summary:${userId}`);
            await cacheService.deletePattern(`dashboard:*:${userId}`);

            return true;
        } catch (error) {
            logger.error('Failed to check and increment quota', { userId, category, error });
            throw error;
        }
    }

    /**
     * Increment quota without checking - used when simulation is completed
     * This should only be called when a simulation status changes to COMPLETED
     */
    static async incrementQuota(userId: string, category: QuotaCategory): Promise<void> {
        try {
            await this.checkAndResetMonthlyCounters(userId);

            // Increment usage
            const updateData: any = {};
            switch (category) {
                case 'VOICE': updateData.monthlyVoiceSims = { increment: 1 }; break;
                case 'IMMIGRATION': updateData.monthlyImmSims = { increment: 1 }; break;
                case 'TCF_TEF': updateData.monthlyTcfTefSims = { increment: 1 }; break;
                case 'TEST': updateData.monthlyTests = { increment: 1 }; break;
                case 'LIVE_SESSION': updateData.monthlyLiveSessions = { increment: 1 }; break;
                case 'AI_MESSAGE': updateData.monthlyAiMessages = { increment: 1 }; break;
            }

            await prisma.user.update({
                where: { id: userId },
                data: updateData
            });

            // Invalidate cached usage summary and dashboard data
            await cacheService.delete(`usage:summary:${userId}`);
            await cacheService.deletePattern(`dashboard:*:${userId}`);

            logger.info(`Quota incremented for ${userId} in ${category}`);
        } catch (error) {
            logger.error('Failed to increment quota', { userId, category, error });
            throw error;
        }
    }

    /**
     * Fetch a summary of user's current usage vs limits (useful for frontend dashboard)
     */
    static async getUsageSummary(userId: string): Promise<any> {
        const cacheKey = `usage:summary:${userId}`;
        const cached = await cacheService.get<any>(cacheKey);
        if (cached) {
            return cached;
        }

        await this.checkAndResetMonthlyCounters(userId);

        const user = await prisma.user.findUnique({
            where: { id: userId },
            select: {
                subscriptionTier: true,
                monthlyVoiceSims: true,
                monthlyImmSims: true,
                monthlyTcfTefSims: true,
                monthlyTests: true,
                monthlyLiveSessions: true,
                monthlyAiMessages: true,
                monthlyResetDate: true
            } as any
        });

        if (!user) throw new Error('User not found');

        const u = user as any;
        const tier: SubscriptionTier = u.subscriptionTier;

        // Calculate usages
        const usage = {
            VOICE: {
                used: u.monthlyVoiceSims || 0,
                limit: await this.getPlanLimit(tier, 'VOICE'),
                remaining: Math.max(0, (await this.getPlanLimit(tier, 'VOICE') || 0) - (u.monthlyVoiceSims || 0))
            },
            IMMIGRATION: {
                used: u.monthlyImmSims || 0,
                limit: await this.getPlanLimit(tier, 'IMMIGRATION'),
                remaining: Math.max(0, (await this.getPlanLimit(tier, 'IMMIGRATION') || 0) - (u.monthlyImmSims || 0))
            },
            TCF_TEF: {
                used: u.monthlyTcfTefSims || 0,
                limit: await this.getPlanLimit(tier, 'TCF_TEF'),
                remaining: Math.max(0, (await this.getPlanLimit(tier, 'TCF_TEF') || 0) - (u.monthlyTcfTefSims || 0))
            },
            TEST: {
                used: u.monthlyTests || 0,
                limit: await this.getPlanLimit(tier, 'TEST'),
                remaining: Math.max(0, (await this.getPlanLimit(tier, 'TEST') || 0) - (u.monthlyTests || 0))
            },
            LIVE_SESSION: {
                used: u.monthlyLiveSessions || 0,
                limit: await this.getPlanLimit(tier, 'LIVE_SESSION'),
                remaining: Math.max(0, (await this.getPlanLimit(tier, 'LIVE_SESSION') || 0) - (u.monthlyLiveSessions || 0))
            },
            AI_MESSAGE: {
                used: u.monthlyAiMessages || 0,
                limit: await this.getPlanLimit(tier, 'AI_MESSAGE'),
                remaining: Math.max(0, (await this.getPlanLimit(tier, 'AI_MESSAGE') || 0) - (u.monthlyAiMessages || 0))
            }
        };

        const result = {
            tier,
            resetDate: u.monthlyResetDate || new Date(),
            usage: {
                voice: {
                    used: usage.VOICE.used,
                    limit: usage.VOICE.limit,
                    percentage: usage.VOICE.limit ? Math.round((usage.VOICE.used / usage.VOICE.limit) * 100) : 0,
                    remaining: usage.VOICE.remaining
                },
                immigration: {
                    used: usage.IMMIGRATION.used,
                    limit: usage.IMMIGRATION.limit,
                    percentage: usage.IMMIGRATION.limit ? Math.round((usage.IMMIGRATION.used / usage.IMMIGRATION.limit) * 100) : 0,
                    remaining: usage.IMMIGRATION.remaining
                },
                tcfTef: {
                    used: usage.TCF_TEF.used,
                    limit: usage.TCF_TEF.limit,
                    percentage: usage.TCF_TEF.limit ? Math.round((usage.TCF_TEF.used / usage.TCF_TEF.limit) * 100) : 0,
                    remaining: usage.TCF_TEF.remaining
                },
                tests: {
                    used: usage.TEST.used,
                    limit: usage.TEST.limit,
                    percentage: usage.TEST.limit ? Math.round((usage.TEST.used / usage.TEST.limit) * 100) : 0,
                    remaining: usage.TEST.remaining
                },
                liveSessions: {
                    used: usage.LIVE_SESSION.used,
                    limit: usage.LIVE_SESSION.limit,
                    percentage: usage.LIVE_SESSION.limit ? Math.round((usage.LIVE_SESSION.used / usage.LIVE_SESSION.limit) * 100) : 0,
                    remaining: usage.LIVE_SESSION.remaining
                },
                aiMessages: {
                    used: usage.AI_MESSAGE.used,
                    limit: usage.AI_MESSAGE.limit,
                    percentage: usage.AI_MESSAGE.limit ? Math.round((usage.AI_MESSAGE.used / usage.AI_MESSAGE.limit) * 100) : 0,
                    remaining: usage.AI_MESSAGE.remaining
                }
            }
        };

        await cacheService.set(cacheKey, result, 30_000); // Cache for 30 seconds
        return result;
    }
}
