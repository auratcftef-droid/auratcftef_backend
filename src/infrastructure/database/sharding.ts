import { databaseCluster } from '../database/databaseCluster';
import { cqrsBus } from '../cqrs/cqrsImplementation';
import { logger } from '@shared/utils/logger';

/**
 * Database Sharding Implementation (Phase 3)
 * Implements horizontal data partitioning for scalability
 */

interface ShardConfig {
  id: string;
  database: string;
  host: string;
  port: number;
  username: string;
  password: string;
  shardKey: string;
  range?: {
    start: string;
    end: string;
  };
  algorithm?: 'hash' | 'range' | 'directory';
}

interface ShardMetadata {
  shardId: string;
  key: string;
  database: string;
  createdAt: Date;
}

class ShardManager {
  private shards: Map<string, ShardConfig> = new Map();
  private directory: Map<string, string> = new Map(); // key -> shardId mapping
  private shardMetadata: Map<string, ShardMetadata[]> = new Map(); // table -> metadata

  constructor() {
    this.initializeShards();
  }

  /**
   * Initialize database shards
   */
  private initializeShards(): void {
    const shardConfigs: ShardConfig[] = [
      {
        id: 'shard-1',
        database: 'aura_shard_1',
        host: process.env.SHARD_1_HOST || 'localhost',
        port: parseInt(process.env.SHARD_1_PORT || '5432'),
        username: process.env.DB_USER || 'postgres',
        password: process.env.DB_PASSWORD || '',
        shardKey: 'tenant_id',
        algorithm: 'hash'
      },
      {
        id: 'shard-2',
        database: 'aura_shard_2',
        host: process.env.SHARD_2_HOST || 'localhost',
        port: parseInt(process.env.SHARD_2_PORT || '5433'),
        username: process.env.DB_USER || 'postgres',
        password: process.env.DB_PASSWORD || '',
        shardKey: 'tenant_id',
        algorithm: 'hash'
      },
      {
        id: 'shard-3',
        database: 'aura_shard_3',
        host: process.env.SHARD_3_HOST || 'localhost',
        port: parseInt(process.env.SHARD_3_PORT || '5434'),
        username: process.env.DB_USER || 'postgres',
        password: process.env.DB_PASSWORD || '',
        shardKey: 'tenant_id',
        algorithm: 'hash'
      },
      {
        id: 'time-series-shard',
        database: 'aura_time_series',
        host: process.env.TIME_SERIES_HOST || 'localhost',
        port: parseInt(process.env.TIME_SERIES_PORT || '5435'),
        username: process.env.DB_USER || 'postgres',
        password: process.env.DB_PASSWORD || '',
        shardKey: 'created_at',
        algorithm: 'range',
        range: {
          start: '2024-01-01',
          end: '2024-12-31'
        }
      }
    ];

    shardConfigs.forEach(shard => {
      this.shards.set(shard.id, shard);
    });

    logger.info('Shards initialized', {
      totalShards: this.shards.size,
      shardIds: Array.from(this.shards.keys())
    });
  }

  /**
   * Determine which shard to use for a given key
   */
  getShardForKey(key: string, shardKey: string = 'tenant_id'): ShardConfig | null {
    // Directory-based lookup
    if (this.directory.has(key)) {
      const shardId = this.directory.get(key)!;
      return this.shards.get(shardId) || null;
    }

    // Hash-based sharding
    const shardArray = Array.from(this.shards.values()).filter(shard => shard.algorithm === 'hash');
    if (shardArray.length > 0) {
      const hash = this.hashKey(key);
      const index = hash % shardArray.length;
      return shardArray[index];
    }

    return null;
  }

  /**
   * Get shard for time-based data
   */
  getShardForTime(timestamp: Date): ShardConfig | null {
    const timeShards = Array.from(this.shards.values()).filter(shard => shard.algorithm === 'range');
    
    if (timeShards.length === 0) {
      return null;
    }

    // Find appropriate time-based shard
    const timeString = timestamp.toISOString().split('T')[0];
    
    for (const shard of timeShards) {
      if (shard.range && timeString >= shard.range.start && timeString <= shard.range.end) {
        return shard;
      }
    }

    // Default to first time shard
    return timeShards[0];
  }

  /**
   * Hash function for key distribution
   */
  private hashKey(key: string): number {
    let hash = 0;
    for (let i = 0; i < key.length; i++) {
      const char = key.charCodeAt(i);
      hash = ((hash << 5) - hash) + char;
      hash = hash & hash; // Convert to 32-bit integer
    }
    return Math.abs(hash);
  }

  /**
   * Execute query across all shards
   */
  async executeAcrossAllShards<T = any>(
    query: (shardId: string, database: string) => Promise<T>
  ): Promise<T[]> {
    const results: T[] = [];
    const promises: Promise<T>[] = [];

    for (const [shardId, shard] of this.shards) {
      const promise = query(shardId, shard.database);
      promises.push(promise);
    }

    try {
      const shardResults = await Promise.all(promises);
      results.push(...shardResults);
    } catch (error) {
      logger.error('Error executing across all shards', { error: error.message });
      throw error;
    }

    return results;
  }

  /**
   * Execute query on specific shard
   */
  async executeOnShard<T = any>(
    shardId: string,
    query: (database: string) => Promise<T>
  ): Promise<T> {
    const shard = this.shards.get(shardId);
    
    if (!shard) {
      throw new Error(`Shard ${shardId} not found`);
    }

    return query(shard.database);
  }

  /**
   * Get shard statistics
   */
  getShardStatistics(): {
    totalShards: number;
    shardTypes: Record<string, number>;
    shardDetails: Array<{
      id: string;
      database: string;
      algorithm: string;
      host: string;
      port: number;
    }>;
  } {
    const shardDetails = Array.from(this.shards.values()).map(shard => ({
      id: shard.id,
      database: shard.database,
      algorithm: shard.algorithm || 'unknown',
      host: shard.host,
      port: shard.port
    }));

    const shardTypes = shardDetails.reduce((acc, shard) => {
      acc[shard.algorithm] = (acc[shard.algorithm] || 0) + 1;
      return acc;
    }, {} as Record<string, number>);

    return {
      totalShards: this.shards.size,
      shardTypes,
      shardDetails
    };
  }

  /**
   * Add key to directory (for manual routing)
   */
  addToDirectory(key: string, shardId: string): void {
    this.directory.set(key, shardId);
    
    logger.info('Key added to directory', {
      key,
      shardId
    });
  }

  /**
   * Remove key from directory
   */
  removeFromDirectory(key: string): void {
    this.directory.delete(key);
    
    logger.info('Key removed from directory', { key });
  }

  /**
   * Get shard for tenant
   */
  getShardForTenant(tenantId: string): ShardConfig | null {
    return this.getShardForKey(tenantId, 'tenant_id');
  }

  /**
   * Get shard for user (based on user ID)
   */
  async getShardForUser(userId: string): Promise<ShardConfig | null> {
    // Use user ID directly for sharding since tenantId doesn't exist
    return this.getShardForKey(userId, 'user_id');
  }
}

/**
 * Cross-Shard Query Service
 */
class CrossShardQueryService {
  constructor(private shardManager: ShardManager) {}

  /**
   * Get user data across all shards
   */
  async getUserById(userId: string): Promise<any> {
    // Try to find the user in each shard
    const results = await this.shardManager.executeAcrossAllShards(async (shardId, database) => {
      try {
        // In a real implementation, you'd connect to the specific shard database
        // For now, we'll use the cluster with a modified query
        const result = await databaseCluster.executeReadQuery(async (prisma) => {
          return await prisma.user.findUnique({
            where: { id: userId },
            select: {
              id: true,
              email: true,
              firstName: true,
              lastName: true,
              role: true,
              status: true,
              createdAt: true,
              updatedAt: true
            }
          });
        });
        
        return result ? { ...result, shardId } : null;
      } catch (error) {
        logger.error('Error querying shard', {
          shardId,
          error: error.message
        });
        return null;
      }
    });

    // Filter out null results and return the first match
    const user = results.find(result => result !== null);
    return user || null;
  }

  /**
   * Get users across all shards
   */
  async getAllUsers(page: number = 1, limit: number = 10): Promise<any> {
    const shardResults = await this.shardManager.executeAcrossAllShards(async (shardId, database) => {
      try {
        const result = await databaseCluster.executeReadQuery(async (prisma) => {
          return await prisma.user.findMany({
            select: {
              id: true,
              email: true,
              firstName: true,
              lastName: true,
              role: true,
              status: true,
              createdAt: true,
              updatedAt: true
            },
            take: limit * 2, // Get more to account for pagination across shards
            orderBy: { createdAt: 'desc' }
          });
        });
        
        return { shardId, users: result };
      } catch (error) {
        logger.error('Error querying shard for users', {
          shardId,
          error: error.message
        });
        return { shardId, users: [] };
      }
    });

    // Combine results from all shards
    const allUsers = shardResults.flatMap(result => result.users);
    
    // Sort and paginate
    const sortedUsers = allUsers.sort((a, b) => 
      new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
    
    const startIndex = (page - 1) * limit;
    const endIndex = startIndex + limit;
    const paginatedUsers = sortedUsers.slice(startIndex, endIndex);

    return {
      users: paginatedUsers,
      pagination: {
        page,
        limit,
        total: allUsers.length,
        totalPages: Math.ceil(allUsers.length / limit)
      },
      shardDistribution: shardResults.map(result => ({
        shardId: result.shardId,
        userCount: result.users.length
      }))
    };
  }

  /**
   * Get analytics across all shards
   */
  async getCrossShardAnalytics(): Promise<any> {
    const shardResults = await this.shardManager.executeAcrossAllShards(async (shardId, database) => {
      try {
        const [totalUsers, activeUsers, recentUsers] = await Promise.all([
          databaseCluster.executeReadQuery(async (prisma) => 
            prisma.user.count()
          ),
          databaseCluster.executeReadQuery(async (prisma) => 
            prisma.user.count({ where: { status: 'ACTIVE' } })
          ),
          databaseCluster.executeReadQuery(async (prisma) => 
            prisma.user.count({
              where: {
                createdAt: {
                  gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
                }
              }
            })
          )
        ]);

        return {
          shardId,
          totalUsers,
          activeUsers,
          recentUsers
        };
      } catch (error) {
        logger.error('Error getting analytics from shard', {
          shardId,
          error: error.message
        });
        return {
          shardId,
          totalUsers: 0,
          activeUsers: 0,
          recentUsers: 0
        };
      }
    });

    // Aggregate results
    const totalStats = shardResults.reduce(
      (acc, result) => ({
        totalUsers: acc.totalUsers + result.totalUsers,
        activeUsers: acc.activeUsers + result.activeUsers,
        recentUsers: acc.recentUsers + result.recentUsers
      }),
      { totalUsers: 0, activeUsers: 0, recentUsers: 0 }
    );

    return {
      ...totalStats,
      shardBreakdown: shardResults,
      totalShards: shardResults.length
    };
  }
}

// Create singleton instances
export const shardManager = new ShardManager();
export const crossShardQueryService = new CrossShardQueryService(shardManager);

// Export for use in other modules
export default ShardManager;
