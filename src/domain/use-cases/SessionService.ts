/**
 * Session Management Service
 * Handles device-limit enforcement, 30-min inactivity, activity tracking,
 * and Redis session caching for 80K+ concurrent users.
 *
 * Device limits per subscription tier (anti-account-sharing):
 *   FREE:       1 device
 *   ESSENTIAL:  2 devices
 *   PREMIUM:    2 devices
 *   PRO:        3 devices
 */

import { prisma } from '@infrastructure/prisma/connection';
import { cacheService } from '@domain/use-cases/CacheService';
import { logger } from '@shared/utils/logger';
import { SubscriptionTier } from '@prisma/client';
import { ForbiddenError } from '@shared/utils/errors';


// ─── Device Limits by Subscription Tier ─────────────────────────────────────
// FREE: 2 so student app + one other device (e.g. admin or second device) both work
export const DEVICE_LIMITS: Record<SubscriptionTier, number> = {
    FREE: 2,
    ESSENTIAL: 2,
    PREMIUM: 2,
    PRO: 3
};

// ─── Inactivity timeout: 30 minutes ─────────────────────────────────────────
export const INACTIVITY_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes

// ─── Types ───────────────────────────────────────────────────────────────────
export interface DeviceInfo {
    deviceId: string;
    userAgent?: string;
    deviceType?: 'MOBILE' | 'DESKTOP' | 'TABLET' | 'OTHER';
}

export interface SessionInfo {
    id: string;
    deviceId: string | null;
    deviceType: string | null;
    userAgent: string | null;
    createdAt: Date;
    lastUsedAt: Date | null;
    lastActivityRoute: string | null;
    isCurrentDevice?: boolean;
}

// ─── Redis Key Helpers ───────────────────────────────────────────────────────
function activityKey(userId: string) { return `session:activity:${userId}`; }
function sessionCacheKey(tokenHash: string) { return `session:rt:${tokenHash}`; }

// ─── SessionService ──────────────────────────────────────────────────────────
export class SessionService {
    /**
     * Check if a user has reached their device limit for their subscription tier.
     * If limit is reached, throws an error with the SESSION_LIMIT_EXCEEDED code.
     * Returns the count of active sessions for the user.
     */
    static async enforceDeviceLimit(
        userId: string,
        tier: SubscriptionTier,
        deviceId?: string
    ): Promise<void> {
        const limit = DEVICE_LIMITS[tier] ?? 1;

        // If this device already has an active session, it's a re-login — not a new device
        if (deviceId) {
            const existing = await prisma.refreshToken.findFirst({
                where: {
                    userId,
                    deviceId,
                    expiresAt: { gt: new Date() }
                },
                select: { id: true }
            });

            if (existing) {
                // Same device re-logging in — allowed, will replace the token
                logger.debug('Device re-login detected, not counting as new device', { userId, deviceId });
                return;
            }
        }

        // Count active (non-expired) sessions for this user, fetching only enough rows to enforce the limit.
        const activeSessions = await prisma.refreshToken.findMany({
            where: {
                userId,
                expiresAt: { gt: new Date() }
            },
            select: { id: true, deviceId: true },
            orderBy: { lastUsedAt: 'asc' }, // oldest first for potential eviction
            take: limit
        });

        // If limit is reached, evict the oldest session instead of blocking login.
        // This prevents "random 403 on login" when a stale session exists.
        if (activeSessions.length >= limit) {
            const toEvict = activeSessions[0];

            logger.warn('Device limit reached for user - evicting oldest session', {
                userId,
                tier,
                limit,
                activeSessionsCount: activeSessions.length,
                requestedDeviceId: deviceId,
                evictedSessionId: toEvict?.id,
                evictedDeviceId: toEvict?.deviceId
            });

            if (toEvict?.id) {
                await prisma.refreshToken.delete({ where: { id: toEvict.id } });
            }
        }

    }

    /**
     * Detect device type from User-Agent string.
     */
    static detectDeviceType(userAgent?: string): 'MOBILE' | 'DESKTOP' | 'TABLET' | 'OTHER' {
        if (!userAgent) return 'OTHER';
        const ua = userAgent.toLowerCase();
        if (/(tablet|ipad|playbook|silk)/.test(ua)) return 'TABLET';
        if (/(mobi|android|iphone|ipod|blackberry|windows phone)/.test(ua)) return 'MOBILE';
        if (/(windows|macintosh|linux|x11)/.test(ua)) return 'DESKTOP';
        return 'OTHER';
    }

    // ─── 30-Minute Inactivity Tracking ─────────────────────────────────────────

    /**
     * Record user activity in Redis (called by auth middleware after every request).
     * Also stores the current route for resume-session UX.
     */
    static async recordActivity(userId: string, route?: string): Promise<void> {
        const payload = JSON.stringify({
            lastActiveAt: Date.now(),
            lastRoute: route ?? '/'
        });
        // TTL slightly longer than inactivity timeout so we can detect expiry
        await cacheService.set(activityKey(userId), payload, INACTIVITY_TIMEOUT_MS + 60_000);
    }

    /**
     * Check if user has been inactive for more than 30 minutes.
     * Returns the last activity route if inactive (for logging/redirect purposes).
     */
    static async checkInactivity(userId: string): Promise<{ inactive: boolean; lastRoute?: string }> {
        const raw = await cacheService.get<string>(activityKey(userId));
        if (!raw) {
            // No record in Redis → first request or Redis miss — not considered inactive
            return { inactive: false };
        }
        try {
            const { lastActiveAt, lastRoute } = JSON.parse(raw);
            const elapsed = Date.now() - lastActiveAt;
            if (elapsed > INACTIVITY_TIMEOUT_MS) {
                return { inactive: true, lastRoute };
            }
            return { inactive: false };
        } catch {
            return { inactive: false };
        }
    }

    /**
     * Evict user's activity from Redis (called on explicit logout).
     * Persists the last route to the DB session record for audit trail.
     */
    static async recordLogoutActivity(
        userId: string,
        refreshTokenId?: string
    ): Promise<string | undefined> {
        const raw = await cacheService.get<string>(activityKey(userId));
        let lastRoute: string | undefined;

        if (raw) {
            try {
                const parsed = JSON.parse(raw);
                lastRoute = parsed.lastRoute;

                // Persist last route to the DB refresh token record for permanent audit trail
                if (refreshTokenId) {
                    await prisma.refreshToken.updateMany({
                        where: { userId, id: refreshTokenId },
                        data: { lastActivityRoute: lastRoute }
                    }).catch(() => { }); // Non-fatal
                }
            } catch { /* ignore */ }
        }

        // Clear activity cache
        await cacheService.set(activityKey(userId), '', 1);
        return lastRoute;
    }

    // ─── Redis Session Caching for refresh token lookups at 80K+ scale ─────────

    /**
     * Cache a validated refresh-token session in Redis.
     * Avoids a DB hit on every token refresh call.
     */
    static async cacheSession(
        tokenHash: string,
        sessionData: { userId: string; role: string; subscriptionTier: string },
        ttlMs: number = 5 * 60 * 1000 // 5-minute cache
    ): Promise<void> {
        await cacheService.set(sessionCacheKey(tokenHash), JSON.stringify(sessionData), ttlMs);
    }

    /**
     * Look up a cached session without hitting the DB.
     */
    static async getCachedSession(tokenHash: string): Promise<{
        userId: string;
        role: string;
        subscriptionTier: string;
    } | null> {
        const raw = await cacheService.get<string>(sessionCacheKey(tokenHash));
        if (!raw) return null;
        try { return JSON.parse(raw); } catch { return null; }
    }

    /**
     * Invalidate a cached session (called on logout or token revocation).
     */
    static async invalidateCachedSession(tokenHash: string): Promise<void> {
        await cacheService.set(sessionCacheKey(tokenHash), '', 1);
    }

    // ─── Session Listing for "Manage Devices" UI ────────────────────────────────

    /**
     * Get all active sessions for a user, formatted for the "Manage Devices" page.
     */
    static async getUserSessions(userId: string, currentDeviceId?: string): Promise<SessionInfo[]> {
        const sessions = await prisma.refreshToken.findMany({
            where: {
                userId,
                expiresAt: { gt: new Date() }
            },
            select: {
                id: true,
                deviceId: true,
                deviceType: true,
                userAgent: true,
                createdAt: true,
                lastUsedAt: true,
                lastActivityRoute: true
            },
            orderBy: { lastUsedAt: 'desc' }
        });

        return sessions.map(s => ({
            ...s,
            isCurrentDevice: currentDeviceId ? s.deviceId === currentDeviceId : false
        }));
    }

    /**
     * Revoke a specific session (device) by session ID.
     * Validates that the session belongs to the requesting user.
     */
    static async revokeSession(userId: string, sessionId: string): Promise<boolean> {
        const result = await prisma.refreshToken.deleteMany({
            where: { id: sessionId, userId }
        });
        if (result.count > 0) {
            logger.info('Session revoked', { userId, sessionId });
        }
        return result.count > 0;
    }

    /**
     * Revoke all sessions for a user except the current one (used by "logout all other devices").
     */
    static async revokeAllOtherSessions(userId: string, keepSessionId: string): Promise<number> {
        const result = await prisma.refreshToken.deleteMany({
            where: { userId, id: { not: keepSessionId } }
        });
        logger.info('Revoked all other sessions', { userId, revoked: result.count });
        return result.count;
    }
}

export default SessionService;
