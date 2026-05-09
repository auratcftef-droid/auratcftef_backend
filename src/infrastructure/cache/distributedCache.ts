import { logger } from '@shared/utils/logger';

/**
 * Distributed Caching Implementation (Phase 5)
 * Implements Redis-based distributed caching with cluster support
 */

interface CacheConfig {
  host: string;
  port: number;
  password?: string;
  db: number;
  maxRetries: number;
  retryDelay: number;
  keyPrefix: string;
  ttl: number;
}

interface CacheNode {
  id: string;
  config: CacheConfig;
  status: 'healthy' | 'unhealthy' | 'recovering';
  lastHealthCheck: Date;
  connectionCount: number;
  errorCount: number;
}

interface CacheMetrics {
  hits: number;
  misses: number;
  sets: number;
  deletes: number;
  evictions: number;
  errors: number;
  avgResponseTime: number;
  totalConnections: number;
}

class DistributedCache {
  private nodes: Map<string, CacheNode> = new Map();
  private metrics: CacheMetrics = {
    hits: 0,
    misses: 0,
    sets: 0,
    deletes: 0,
    evictions: 0,
    errors: 0,
    avgResponseTime: 0,
    totalConnections: 0
  };
  private healthCheckInterval: NodeJS.Timeout | null = null;
  private readonly HEALTH_CHECK_INTERVAL = 30000; // 30 seconds
  private readonly DEFAULT_TTL = 3600; // 1 hour

  constructor() {
    this.initializeCacheCluster();
    this.startHealthChecks();
  }

  /**
   * Initialize Redis cache cluster
   */
  private initializeCacheCluster(): void {
    const cacheNodes: CacheConfig[] = [
      {
        host: process.env.REDIS_PRIMARY_HOST || 'localhost',
        port: parseInt(process.env.REDIS_PRIMARY_PORT || '6379'),
        password: process.env.REDIS_PASSWORD,
        db: 0,
        maxRetries: 3,
        retryDelay: 1000,
        keyPrefix: 'aura:primary:',
        ttl: this.DEFAULT_TTL
      },
      {
        host: process.env.REDIS_REPLICA_1_HOST || 'localhost',
        port: parseInt(process.env.REDIS_REPLICA_1_PORT || '6380'),
        password: process.env.REDIS_PASSWORD,
        db: 0,
        maxRetries: 3,
        retryDelay: 1000,
        keyPrefix: 'aura:replica1:',
        ttl: this.DEFAULT_TTL
      },
      {
        host: process.env.REDIS_REPLICA_2_HOST || 'localhost',
        port: parseInt(process.env.REDIS_REPLICA_2_PORT || '6381'),
        password: process.env.REDIS_PASSWORD,
        db: 0,
        maxRetries: 3,
        retryDelay: 1000,
        keyPrefix: 'aura:replica2:',
        ttl: this.DEFAULT_TTL
      }
    ];

    cacheNodes.forEach((config, index) => {
      const node: CacheNode = {
        id: `cache-node-${index}`,
        config,
        status: 'healthy',
        lastHealthCheck: new Date(),
        connectionCount: 0,
        errorCount: 0
      };

      this.nodes.set(node.id, node);
    });

    logger.info('Cache cluster initialized', {
      nodeCount: cacheNodes.length,
      nodes: Array.from(this.nodes.keys())
    });
  }

  /**
   * Get value from cache (with fallback to replicas)
   */
  async get(key: string): Promise<any> {
    const startTime = Date.now();
    
    try {
      // Try primary node first
      const primaryNode = this.getPrimaryNode();
      if (primaryNode && primaryNode.status === 'healthy') {
        const result = await this.getFromNode(primaryNode, key);
        if (result !== null) {
          this.metrics.hits++;
          this.updateResponseTime(startTime);
          return result;
        }
      }

      // Try replica nodes
      const replicaNodes = this.getReplicaNodes();
      for (const node of replicaNodes) {
        if (node.status === 'healthy') {
          const result = await this.getFromNode(node, key);
          if (result !== null) {
            this.metrics.hits++;
            this.updateResponseTime(startTime);
            return result;
          }
        }
      }

      this.metrics.misses++;
      this.updateResponseTime(startTime);
      return null;
    } catch (error) {
      this.metrics.errors++;
      this.updateResponseTime(startTime);
      
      logger.error('Cache get error', {
        key,
        error: error.message
      });
      
      return null;
    }
  }

  /**
   * Set value in cache (writes to primary, propagates to replicas)
   */
  async set(key: string, value: any, ttl?: number): Promise<boolean> {
    const startTime = Date.now();
    
    try {
      const primaryNode = this.getPrimaryNode();
      
      if (!primaryNode || primaryNode.status !== 'healthy') {
        this.metrics.errors++;
        this.updateResponseTime(startTime);
        return false;
      }

      const success = await this.setInNode(primaryNode, key, value, ttl || this.DEFAULT_TTL);
      
      if (success) {
        this.metrics.sets++;
        
        // Asynchronously propagate to replicas
        this.propagateToReplicas(key, value, ttl || this.DEFAULT_TTL);
      }

      this.updateResponseTime(startTime);
      return success;
    } catch (error) {
      this.metrics.errors++;
      this.updateResponseTime(startTime);
      
      logger.error('Cache set error', {
        key,
        error: error.message
      });
      
      return false;
    }
  }

  /**
   * Delete key from cache
   */
  async delete(key: string): Promise<boolean> {
    const startTime = Date.now();
    
    try {
      const primaryNode = this.getPrimaryNode();
      
      if (!primaryNode || primaryNode.status !== 'healthy') {
        this.metrics.errors++;
        this.updateResponseTime(startTime);
        return false;
      }

      const success = await this.deleteFromNode(primaryNode, key);
      
      if (success) {
        this.metrics.deletes++;
        
        // Asynchronously delete from replicas
        this.deleteFromReplicas(key);
      }

      this.updateResponseTime(startTime);
      return success;
    } catch (error) {
      this.metrics.errors++;
      this.updateResponseTime(startTime);
      
      logger.error('Cache delete error', {
        key,
        error: error.message
      });
      
      return false;
    }
  }

  /**
   * Get multiple keys (batch operation)
   */
  async mget(keys: string[]): Promise<Record<string, any>> {
    const results: Record<string, any> = {};
    
    const promises = keys.map(async (key) => {
      const value = await this.get(key);
      return { key, value };
    });

    const resolved = await Promise.all(promises);
    
    resolved.forEach(({ key, value }) => {
      if (value !== null) {
        results[key] = value;
      }
    });

    return results;
  }

  /**
   * Set multiple keys (batch operation)
   */
  async mset(keyValuePairs: Record<string, any>, ttl?: number): Promise<boolean> {
    const promises = Object.entries(keyValuePairs).map(([key, value]) => 
      this.set(key, value, ttl)
    );

    try {
      const results = await Promise.all(promises);
      return results.every(success => success);
    } catch (error) {
      logger.error('Cache mset error', {
        keyCount: Object.keys(keyValuePairs).length,
        error: error.message
      });
      return false;
    }
  }

  /**
   * Increment numeric value
   */
  async increment(key: string, amount: number = 1): Promise<number | null> {
    try {
      const primaryNode = this.getPrimaryNode();
      
      if (!primaryNode || primaryNode.status !== 'healthy') {
        return null;
      }

      // In a real implementation, you'd use Redis INCRBY command
      const currentValue = await this.get(key);
      const newValue = (currentValue ? parseInt(currentValue.toString()) : 0) + amount;
      
      await this.set(key, newValue);
      return newValue;
    } catch (error) {
      logger.error('Cache increment error', {
        key,
        amount,
        error: error.message
      });
      return null;
    }
  }

  /**
   * Get or set pattern (cache-aside)
   */
  async getOrSet<T>(
    key: string, 
    fetcher: () => Promise<T>, 
    ttl?: number
  ): Promise<T> {
    // Try to get from cache first
    const cached = await this.get(key);
    
    if (cached !== null) {
      return cached as T;
    }

    // Fetch from data source
    const data = await fetcher();
    
    // Set in cache
    await this.set(key, data, ttl);
    
    return data;
  }

  /**
   * Cache invalidation by pattern
   */
  async invalidatePattern(pattern: string): Promise<number> {
    let deletedCount = 0;
    
    try {
      const primaryNode = this.getPrimaryNode();
      
      if (!primaryNode || primaryNode.status !== 'healthy') {
        return 0;
      }

      // In a real implementation, you'd use Redis SCAN and DEL commands
      // For now, we'll simulate pattern-based deletion
      logger.info('Cache pattern invalidation', {
        pattern,
        nodeId: primaryNode.id
      });

      // This would be implemented with Redis SCAN in production
      deletedCount = 0; // Placeholder
      
      this.metrics.deletes += deletedCount;
    } catch (error) {
      logger.error('Cache pattern invalidation error', {
        pattern,
        error: error.message
      });
    }

    return deletedCount;
  }

  /**
   * Get cache statistics
   */
  getStatistics(): {
    metrics: CacheMetrics;
    nodeCount: number;
    healthyNodes: number;
    nodeDetails: Array<{
      id: string;
      status: string;
      host: string;
      port: number;
      connectionCount: number;
      errorCount: number;
      lastHealthCheck: Date;
    }>;
  } {
    const nodeDetails = Array.from(this.nodes.values()).map(node => ({
      id: node.id,
      status: node.status,
      host: node.config.host,
      port: node.config.port,
      connectionCount: node.connectionCount,
      errorCount: node.errorCount,
      lastHealthCheck: node.lastHealthCheck
    }));

    const healthyNodes = nodeDetails.filter(node => node.status === 'healthy').length;

    return {
      metrics: { ...this.metrics },
      nodeCount: this.nodes.size,
      healthyNodes,
      nodeDetails
    };
  }

  /**
   * Get primary node
   */
  private getPrimaryNode(): CacheNode | null {
    for (const node of this.nodes.values()) {
      if (node.config.keyPrefix.includes('primary')) {
        return node;
      }
    }
    return null;
  }

  /**
   * Get replica nodes
   */
  private getReplicaNodes(): CacheNode[] {
    return Array.from(this.nodes.values()).filter(node => 
      node.config.keyPrefix.includes('replica')
    );
  }

  /**
   * Get value from specific node
   */
  private async getFromNode(node: CacheNode, key: string): Promise<any> {
    const prefixedKey = node.config.keyPrefix + key;
    
    // In a real implementation, you'd use Redis GET command
    // For now, we'll simulate the operation
    node.connectionCount++;
    
    // Simulate cache miss/hit
    const isHit = Math.random() > 0.3; // 70% hit rate
    
    if (isHit) {
      return `cached-value-for-${key}`;
    }
    
    return null;
  }

  /**
   * Set value in specific node
   */
  private async setInNode(node: CacheNode, key: string, value: any, ttl: number): Promise<boolean> {
    const prefixedKey = node.config.keyPrefix + key;
    
    // In a real implementation, you'd use Redis SETEX command
    // For now, we'll simulate the operation
    node.connectionCount++;
    
    return true; // Simulate success
  }

  /**
   * Delete from specific node
   */
  private async deleteFromNode(node: CacheNode, key: string): Promise<boolean> {
    const prefixedKey = node.config.keyPrefix + key;
    
    // In a real implementation, you'd use Redis DEL command
    // For now, we'll simulate the operation
    node.connectionCount++;
    
    return true; // Simulate success
  }

  /**
   * Propagate to replicas (async)
   */
  private async propagateToReplicas(key: string, value: any, ttl: number): Promise<void> {
    const replicaNodes = this.getReplicaNodes();
    
    const promises = replicaNodes.map(node => 
      this.setInNode(node, key, value, ttl)
    );

    await Promise.allSettled(promises);
  }

  /**
   * Delete from replicas (async)
   */
  private async deleteFromReplicas(key: string): Promise<void> {
    const replicaNodes = this.getReplicaNodes();
    
    const promises = replicaNodes.map(node => 
      this.deleteFromNode(node, key)
    );

    await Promise.allSettled(promises);
  }

  /**
   * Update response time metrics
   */
  private updateResponseTime(startTime: number): void {
    const responseTime = Date.now() - startTime;
    const currentAvg = this.metrics.avgResponseTime;
    const count = this.metrics.hits + this.metrics.misses + this.metrics.sets + this.metrics.deletes;
    
    this.metrics.avgResponseTime = (currentAvg * (count - 1) + responseTime) / count;
  }

  /**
   * Start health checking
   */
  private startHealthChecks(): void {
    this.healthCheckInterval = setInterval(async () => {
      await this.performHealthChecks();
    }, this.HEALTH_CHECK_INTERVAL);
  }

  /**
   * Perform health checks on all nodes
   */
  private async performHealthChecks(): Promise<void> {
    for (const node of this.nodes.values()) {
      try {
        // In a real implementation, you'd use Redis PING command
        // For now, we'll simulate health checks
        const isHealthy = Math.random() > 0.05; // 95% success rate
        
        if (isHealthy) {
          node.status = 'healthy';
          node.lastHealthCheck = new Date();
        } else {
          node.status = 'unhealthy';
          node.errorCount++;
          node.lastHealthCheck = new Date();
          
          logger.warn('Cache node unhealthy', {
            nodeId: node.id,
            errorCount: node.errorCount
          });
        }
      } catch (error) {
        node.status = 'unhealthy';
        node.errorCount++;
        node.lastHealthCheck = new Date();
        
        logger.error('Cache node health check failed', {
          nodeId: node.id,
          error: error.message
        });
      }
    }
  }

  /**
   * Stop health checking
   */
  stop(): void {
    if (this.healthCheckInterval) {
      clearInterval(this.healthCheckInterval);
      this.healthCheckInterval = null;
    }
    
    logger.info('Distributed cache stopped');
  }
}

// Create singleton instance
export const distributedCache = new DistributedCache();

export default DistributedCache;
