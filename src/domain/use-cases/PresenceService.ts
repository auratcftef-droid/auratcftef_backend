import { pusherService } from './PusherService';
import { redisPubClient } from '@config/redis';
import { logger } from '@shared/utils/logger';

export class PresenceService {
  private readonly PRESENCE_CHANNEL = 'presence-presence-channel';
  private readonly PRESENCE_TTL = 60; // 60 seconds TTL
  private readonly HEARTBEAT_INTERVAL = 30; // 30 seconds between heartbeats

  /**
   * Handle HTTP heartbeat from client
   */
  async heartbeat(userId: string, status: string = 'online'): Promise<void> {
    try {
      if (redisPubClient && redisPubClient.status === 'ready') {
        const presenceKey = `presence:${userId}`;
        const presenceData = {
          user_id: userId,
          status: status,
          last_seen: new Date().toISOString(),
          connected_at: new Date().toISOString()
        };

        // Use Redis pipeline for atomic operations
        const pipeline = redisPubClient.pipeline();
        
        // Set presence data with TTL - fix Redis syntax
        pipeline.hset(presenceKey, 'user_id', userId);
        pipeline.hset(presenceKey, 'status', status);
        pipeline.hset(presenceKey, 'last_seen', new Date().toISOString());
        pipeline.hset(presenceKey, 'connected_at', new Date().toISOString());
        pipeline.expire(presenceKey, this.PRESENCE_TTL);
        
        // Add to online users set
        pipeline.sadd('users:online', userId);
        
        // Update last active timestamp - fix parameter order
        pipeline.zadd('users:last_active', Date.now(), userId);
        
        await pipeline.exec();

        // Send real-time update via Pusher
        await this.sendPresenceUpdate(userId, true);
        
        logger.debug(`Heartbeat processed for user ${userId}, status: ${status}`);
      }
    } catch (error) {
      logger.error('Heartbeat failed:', error);
      throw error;
    }
  }

  /**
   * Mark user as offline (called when user explicitly logs out or session expires)
   */
  async setOffline(userId: string): Promise<void> {
    try {
      if (redisPubClient && redisPubClient.status === 'ready') {
        const presenceKey = `presence:${userId}`;
        
        // Get last presence data for last_seen
        const lastPresence = await redisPubClient.hgetall(presenceKey);
        
        const pipeline = redisPubClient.pipeline();
        
        // Remove presence data
        pipeline.del(presenceKey);
        
        // Remove from online users set
        pipeline.srem('users:online', userId);
        
        // Store last seen time (keep for 30 days)
        if (lastPresence && lastPresence.last_seen) {
          await redisPubClient.setex(
            `last_seen:${userId}`, 
            30 * 24 * 3600, // 30 days
            lastPresence.last_seen
          );
        }
        
        await pipeline.exec();

        // Send real-time update via Pusher
        await this.sendPresenceUpdate(userId, false);
        
        logger.debug(`User ${userId} marked as offline`);
      }
    } catch (error) {
      logger.error('Set offline failed:', error);
      throw error;
    }
  }

  /**
   * Check if user is online using Redis presence data
   */
  async isUserOnline(userId: string): Promise<boolean> {
    try {
      if (redisPubClient && redisPubClient.status === 'ready') {
        const exists = await redisPubClient.exists(`presence:${userId}`);
        return !!exists;
      }
      return false;
    } catch (error) {
      logger.error('Presence check failed:', error);
      return false;
    }
  }

  /**
   * Get online status for multiple users efficiently
   */
  async getUsersOnlineStatus(userIds: string[]): Promise<Map<string, boolean>> {
    const status = new Map<string, boolean>();
    
    try {
      if (redisPubClient && redisPubClient.status === 'ready') {
        const pipeline = redisPubClient.pipeline();
        
        // Check presence for all users
        userIds.forEach(id => {
          pipeline.exists(`presence:${id}`);
        });
        
        const results = await pipeline.exec();
        
        userIds.forEach((id, index) => {
          const exists = results?.[index]?.[1];
          status.set(id, !!exists);
        });
      } else {
        // Fallback: all offline if Redis unavailable
        userIds.forEach(id => status.set(id, false));
      }
    } catch (error) {
      logger.error('Batch presence check failed:', error);
      // Fallback: all offline
      userIds.forEach(id => status.set(id, false));
    }
    
    return status;
  }

  /**
   * Get all currently online users
   */
  async getOnlineUsers(): Promise<string[]> {
    try {
      if (redisPubClient && redisPubClient.status === 'ready') {
        return await redisPubClient.smembers('users:online');
      }
      return [];
    } catch (error) {
      logger.error('Failed to get online users:', error);
      return [];
    }
  }

  /**
   * Get detailed presence status for a user
   */
  async getUserPresence(userId: string): Promise<any> {
    try {
      if (redisPubClient && redisPubClient.status === 'ready') {
        const presence = await redisPubClient.hgetall(`presence:${userId}`);
        
        if (presence) {
          return {
            user_id: userId,
            status: presence.status || 'online',
            last_seen: presence.last_seen,
            connected_at: presence.connected_at,
            is_online: true
          };
        }
        
        // User is offline, get last seen
        const lastSeen = await redisPubClient.get(`last_seen:${userId}`);
        return {
          user_id: userId,
          status: 'offline',
          last_seen: lastSeen,
          is_online: false
        };
      }
      
      return {
        user_id: userId,
        status: 'offline',
        last_seen: null,
        is_online: false
      };
    } catch (error) {
      logger.error('Failed to get user presence:', error);
      return {
        user_id: userId,
        status: 'offline',
        last_seen: null,
        is_online: false
      };
    }
  }

  /**
   * Send presence update via Pusher for real-time frontend updates
   */
  async sendPresenceUpdate(userId: string, isOnline: boolean): Promise<void> {
    try {
      await pusherService.sendPresenceUpdate(userId, isOnline);
    } catch (error) {
      // Don't fail if Pusher is unavailable - presence is optional
      logger.warn('Pusher unavailable for presence update:', error);
    }
  }

  /**
   * Cleanup expired presence data (called by background job)
   */
  async cleanupExpiredPresence(): Promise<void> {
    try {
      if (redisPubClient && redisPubClient.status === 'ready') {
        // This is handled automatically by Redis TTL, but we can clean up last_seen records
        // that are older than 30 days
        const pattern = 'last_seen:*';
        const keys = await redisPubClient.keys(pattern);
        
        if (keys.length > 0) {
          const pipeline = redisPubClient.pipeline();
          keys.forEach(key => pipeline.ttl(key));
          const ttls = await pipeline.exec();
          
          // Remove keys with expired TTL (negative TTL means expired)
          const expiredKeys = keys.filter((_, index) => {
            const ttl = ttls?.[index]?.[1] as number;
            return ttl !== undefined && ttl < 0;
          });
          
          if (expiredKeys.length > 0) {
            await redisPubClient.del(...expiredKeys);
            logger.debug(`Cleaned up ${expiredKeys.length} expired last_seen records`);
          }
        }
      }
    } catch (error) {
      logger.error('Cleanup failed:', error);
    }
  }
}
