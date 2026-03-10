import Redis from 'ioredis';
import { logger } from '@shared/utils/logger';

/**
 * Cache Service with Redis support and in-memory fallback
 * Provides high-performance caching for dashboard and statistics
 */

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

class CacheService {
  private redis: Redis | null = null;
  private isRedisConnected: boolean = false;
  private memoryCache: Map<string, CacheEntry<any>> = new Map();
  private readonly DEFAULT_TTL = 5 * 60 * 1000; // 5 minutes in ms

  constructor() {
    this.initializeRedis();
    this.startMemoryCleanup();
  }

  /**
   * Initialize Redis connection
   */
  private initializeRedis() {
    try {
      const redisUrl = process.env.REDIS_URL;

      if (!redisUrl) {
        logger.info('REDIS_URL not set, using in-memory cache');
        return;
      }

      this.redis = new Redis(redisUrl, {
        maxRetriesPerRequest: 3,
        retryStrategy: (times) => {
          const delay = Math.min(times * 50, 2000);
          return delay;
        },
        lazyConnect: true,
        enableReadyCheck: true
      });

      this.redis.on('connect', () => {
        this.isRedisConnected = true;
        logger.info('✅ Redis connected successfully');
      });

      this.redis.on('error', (error) => {
        this.isRedisConnected = false;
        logger.warn('Redis error (falling back to memory cache):', error.message);
      });

      this.redis.on('close', () => {
        this.isRedisConnected = false;
        logger.warn('Redis connection closed, using memory cache');
      });

      // Attempt connection
      this.redis.connect().catch((error) => {
        logger.warn('Redis connection failed, using in-memory cache:', error.message);
        this.isRedisConnected = false;
      });
    } catch (error: any) {
      logger.warn('Failed to initialize Redis, using in-memory cache:', error.message);
      this.isRedisConnected = false;
    }
  }

  /**
   * Get value from cache (async)
   */
  async get<T>(key: string): Promise<T | null> {
    // Try Redis first
    if (this.isRedisConnected && this.redis) {
      try {
        const value = await this.redis.get(key);
        if (value) {
          return JSON.parse(value) as T;
        }
      } catch (error: any) {
        logger.error('Redis get error, falling back to memory:', { key, error: error.message });
      }
    }

    // Fallback to memory cache
    const entry = this.memoryCache.get(key);
    if (!entry) return null;

    if (Date.now() > entry.expiresAt) {
      this.memoryCache.delete(key);
      return null;
    }

    return entry.data as T;
  }

  /**
   * Set value in cache (async)
   * @param key - Cache key
   * @param value - Value to cache
   * @param ttlMs - Time to live in milliseconds (default: 5 minutes)
   */
  async set(key: string, value: any, ttlMs: number = this.DEFAULT_TTL): Promise<boolean> {
    const ttlSeconds = Math.ceil(ttlMs / 1000);

    // Try Redis first
    if (this.isRedisConnected && this.redis) {
      try {
        const serialized = JSON.stringify(value);
        await this.redis.setex(key, ttlSeconds, serialized);
        return true;
      } catch (error: any) {
        logger.error('Redis set error, falling back to memory:', { key, error: error.message });
      }
    }

    // Fallback to memory cache
    const expiresAt = Date.now() + ttlMs;
    this.memoryCache.set(key, { data: value, expiresAt });
    return true;
  }

  /**
   * Delete value from cache
   */
  async delete(key: string): Promise<boolean> {
    // Delete from Redis
    if (this.isRedisConnected && this.redis) {
      try {
        await this.redis.del(key);
      } catch (error: any) {
        logger.error('Redis delete error:', { key, error: error.message });
      }
    }

    // Delete from memory cache
    this.memoryCache.delete(key);
    return true;
  }

  /**
   * Delete multiple keys matching a pattern
   */
  async deletePattern(pattern: string): Promise<number> {
    let deletedCount = 0;

    // Delete from Redis
    if (this.isRedisConnected && this.redis) {
      try {
        const keys = await this.redis.keys(pattern);
        if (keys.length > 0) {
          await this.redis.del(...keys);
          deletedCount = keys.length;
        }
      } catch (error: any) {
        logger.error('Redis deletePattern error:', { pattern, error: error.message });
      }
    }

    // Delete from memory cache
    for (const key of this.memoryCache.keys()) {
      if (this.matchPattern(key, pattern)) {
        this.memoryCache.delete(key);
        deletedCount++;
      }
    }

    return deletedCount;
  }

  /**
   * Clear all cache
   */
  async clear(): Promise<boolean> {
    // Clear Redis
    if (this.isRedisConnected && this.redis) {
      try {
        await this.redis.flushdb();
      } catch (error: any) {
        logger.error('Redis clear error:', error.message);
      }
    }

    // Clear memory cache
    this.memoryCache.clear();
    logger.info('Cache cleared');
    return true;
  }

  /**
   * Check if cache service is ready
   */
  isReady(): boolean {
    return this.isRedisConnected || this.memoryCache.size >= 0;
  }

  /**
   * Get cache mode (redis or memory)
   */
  getMode(): 'redis' | 'memory' {
    return this.isRedisConnected ? 'redis' : 'memory';
  }

  /**
   * Cleanup expired entries from memory cache
   */
  private cleanup(): void {
    const now = Date.now();
    for (const [key, entry] of this.memoryCache.entries()) {
      if (now > entry.expiresAt) {
        this.memoryCache.delete(key);
      }
    }
  }

  /**
   * Start periodic cleanup for memory cache
   */
  private startMemoryCleanup(): void {
    if (typeof setInterval !== 'undefined') {
      setInterval(() => {
        this.cleanup();
      }, 10 * 60 * 1000); // Every 10 minutes
    }
  }

  /**
   * Simple pattern matching for cache keys
   */
  private matchPattern(key: string, pattern: string): boolean {
    const regex = new RegExp('^' + pattern.replace(/\*/g, '.*') + '$');
    return regex.test(key);
  }

  /**
   * Get cache statistics
   */
  getStats() {
    return {
      mode: this.getMode(),
      redisConnected: this.isRedisConnected,
      memoryCacheSize: this.memoryCache.size,
      memoryKeys: Array.from(this.memoryCache.keys())
    };
  }

  // ===== Cache Key Generators =====

  static getUserStatsKey(userId: string): string {
    return `stats:user:${userId}`;
  }

  static getDashboardKey(userId: string): string {
    return `dashboard:user:${userId}`;
  }

  static getXPKey(userId: string): string {
    return `xp:user:${userId}`;
  }

  static getLeaderboardKey(timeframe: string = 'all'): string {
    return `leaderboard:${timeframe}`;
  }

  static getUserPattern(userId: string): string {
    return `*:user:${userId}`;
  }
  // ===== JWT Token Blacklisting =====

  /**
   * Blacklist a JWT token's unique ID (jti) on logout.
   * Stores the jti in cache until the token would have expired naturally.
   * @param jti   - The `jti` claim from the JWT (uuid)
   * @param ttlMs - Remaining lifetime of the token in ms (usually 24h)
   */
  async blacklistJti(jti: string, ttlMs: number): Promise<void> {
    // Use a short prefix so we can scan/delete all JWT blacklist keys if needed
    const key = `jwt:blacklist:${jti}`;
    await this.set(key, '1', ttlMs);
    logger.debug('JWT token blacklisted', { jti: jti.slice(0, 8) + '...' });
  }

  /**
   * Check if a JWT's jti has been blacklisted (i.e. the token was explicitly revoked).
   * Returns true if the token should be rejected.
   */
  async isJtiBlacklisted(jti: string): Promise<boolean> {
    const key = `jwt:blacklist:${jti}`;
    const value = await this.get<string>(key);
    return value === '1';
  }
}

// Singleton instance
export const cacheService = new CacheService();
export default CacheService;


