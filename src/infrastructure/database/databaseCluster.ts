import { PrismaClient } from '@prisma/client';
import { logger } from '@shared/utils/logger';

/**
 * Database Cluster Manager (Phase 3)
 * Implements PostgreSQL clustering, read replicas, and connection pooling
 */

interface ClusterNode {
  id: string;
  type: 'primary' | 'replica';
  host: string;
  port: number;
  database: string;
  username: string;
  password: string;
  maxConnections: number;
  currentConnections: number;
  status: 'healthy' | 'unhealthy' | 'readonly';
  lastHealthCheck: Date;
  lag?: number; // Replication lag in milliseconds
}

interface ConnectionPool {
  node: ClusterNode;
  connections: PrismaClient[];
  available: PrismaClient[];
  maxConnections: number;
  minConnections: number;
}

class DatabaseCluster {
  private nodes: Map<string, ClusterNode> = new Map();
  private pools: Map<string, ConnectionPool> = new Map();
  private healthCheckInterval: NodeJS.Timeout | null = null;
  private readonly HEALTH_CHECK_INTERVAL = 30000; // 30 seconds
  private readonly REPLICATION_LAG_THRESHOLD = 1000; // 1 second

  constructor() {
    this.initializeCluster();
    this.startHealthChecks();
  }

  /**
   * Initialize database cluster with primary and replicas
   */
  private initializeCluster() {
    // Primary node (writes)
    const primary: ClusterNode = {
      id: 'primary-1',
      type: 'primary',
      host: process.env.DB_PRIMARY_HOST || 'localhost',
      port: parseInt(process.env.DB_PRIMARY_PORT || '5432'),
      database: process.env.DB_NAME || 'aura_platform',
      username: process.env.DB_USER || 'postgres',
      password: process.env.DB_PASSWORD || '',
      maxConnections: 100,
      currentConnections: 0,
      status: 'healthy',
      lastHealthCheck: new Date()
    };

    // Replica nodes (reads)
    const replicas: ClusterNode[] = [
      {
        id: 'replica-1',
        type: 'replica',
        host: process.env.DB_REPLICA_1_HOST || 'localhost',
        port: parseInt(process.env.DB_REPLICA_1_PORT || '5433'),
        database: process.env.DB_NAME || 'aura_platform',
        username: process.env.DB_USER || 'postgres',
        password: process.env.DB_PASSWORD || '',
        maxConnections: 50,
        currentConnections: 0,
        status: 'healthy',
        lastHealthCheck: new Date()
      },
      {
        id: 'replica-2',
        type: 'replica',
        host: process.env.DB_REPLICA_2_HOST || 'localhost',
        port: parseInt(process.env.DB_REPLICA_2_PORT || '5434'),
        database: process.env.DB_NAME || 'aura_platform',
        username: process.env.DB_USER || 'postgres',
        password: process.env.DB_PASSWORD || '',
        maxConnections: 50,
        currentConnections: 0,
        status: 'healthy',
        lastHealthCheck: new Date()
      }
    ];

    // Register nodes
    this.nodes.set(primary.id, primary);
    replicas.forEach(replica => this.nodes.set(replica.id, replica));

    // Create connection pools
    this.createConnectionPool(primary, 20, 5); // Primary: 20 max, 5 min
    replicas.forEach(replica => {
      this.createConnectionPool(replica, 15, 3); // Replicas: 15 max, 3 min
    });

    logger.info('Database cluster initialized', {
      primary: primary.id,
      replicas: replicas.map(r => r.id),
      totalNodes: this.nodes.size
    });
  }

  /**
   * Create connection pool for a node
   */
  private async createConnectionPool(node: ClusterNode, maxConnections: number, minConnections: number) {
    const pool: ConnectionPool = {
      node,
      connections: [],
      available: [],
      maxConnections,
      minConnections
    };

    // Create minimum connections
    for (let i = 0; i < minConnections; i++) {
      try {
        const connection = await this.createConnection(node);
        pool.connections.push(connection);
        pool.available.push(connection);
        node.currentConnections++;
      } catch (error) {
        logger.error('Failed to create initial connection', {
          nodeId: node.id,
          error: error.message
        });
      }
    }

    this.pools.set(node.id, pool);
    logger.info('Connection pool created', {
      nodeId: node.id,
      minConnections,
      maxConnections,
      initialConnections: pool.connections.length
    });
  }

  /**
   * Create a database connection
   */
  private async createConnection(node: ClusterNode): Promise<PrismaClient> {
    const connectionString = `postgresql://${node.username}:${node.password}@${node.host}:${node.port}/${node.database}`;
    
    const prisma = new PrismaClient({
      datasources: {
        db: {
          url: connectionString
        }
      },
      log: ['error', 'warn']
    });

    // Test connection
    await prisma.$connect();
    
    return prisma;
  }

  /**
   * Get connection for write operations (primary only)
   */
  async getWriteConnection(): Promise<PrismaClient> {
    const primaryNode = Array.from(this.nodes.values()).find(node => node.type === 'primary');
    
    if (!primaryNode) {
      throw new Error('No primary database node available');
    }

    if (primaryNode.status !== 'healthy') {
      throw new Error('Primary database node is unhealthy');
    }

    return this.getConnection(primaryNode.id);
  }

  /**
   * Get connection for read operations (replica with least connections)
   */
  async getReadConnection(): Promise<PrismaClient> {
    const replicaNodes = Array.from(this.nodes.values())
      .filter(node => node.type === 'replica' && node.status === 'healthy')
      .sort((a, b) => a.currentConnections - b.currentConnections);

    if (replicaNodes.length === 0) {
      // Fallback to primary if no replicas available
      logger.warn('No healthy replicas available, falling back to primary');
      return this.getWriteConnection();
    }

    // Choose replica with least connections and lowest lag
    const bestReplica = replicaNodes.reduce((best, current) => {
      if (!best) return current;
      
      const bestScore = best.currentConnections + (best.lag || 0);
      const currentScore = current.currentConnections + (current.lag || 0);
      
      return currentScore < bestScore ? current : best;
    });

    return this.getConnection(bestReplica.id);
  }

  /**
   * Get connection from pool
   */
  private async getConnection(nodeId: string): Promise<PrismaClient> {
    const pool = this.pools.get(nodeId);
    
    if (!pool) {
      throw new Error(`No connection pool found for node ${nodeId}`);
    }

    // Try to get available connection
    if (pool.available.length > 0) {
      const connection = pool.available.pop()!;
      return connection;
    }

    // Create new connection if under max limit
    if (pool.connections.length < pool.maxConnections) {
      try {
        const connection = await this.createConnection(pool.node);
        pool.connections.push(connection);
        pool.node.currentConnections++;
        return connection;
      } catch (error) {
        logger.error('Failed to create new connection', {
          nodeId,
          error: error.message
        });
        throw error;
      }
    }

    // Wait for available connection (with timeout)
    return this.waitForConnection(pool, 5000); // 5 second timeout
  }

  /**
   * Wait for available connection
   */
  private async waitForConnection(pool: ConnectionPool, timeout: number): Promise<PrismaClient> {
    const startTime = Date.now();
    
    return new Promise((resolve, reject) => {
      const checkInterval = setInterval(() => {
        if (pool.available.length > 0) {
          clearInterval(checkInterval);
          const connection = pool.available.pop()!;
          resolve(connection);
          return;
        }

        if (Date.now() - startTime > timeout) {
          clearInterval(checkInterval);
          reject(new Error('Connection timeout: No available connections in pool'));
        }
      }, 100);
    });
  }

  /**
   * Return connection to pool
   */
  async returnConnection(connection: PrismaClient, nodeId: string): Promise<void> {
    const pool = this.pools.get(nodeId);
    
    if (!pool) {
      // Close connection if pool not found
      await connection.$disconnect();
      return;
    }

    // Check if connection is still valid
    try {
      await connection.$queryRaw`SELECT 1`;
      pool.available.push(connection);
    } catch (error) {
      // Remove invalid connection
      const index = pool.connections.indexOf(connection);
      if (index > -1) {
        pool.connections.splice(index, 1);
        pool.node.currentConnections--;
      }
      await connection.$disconnect();
      
      logger.warn('Invalid connection removed from pool', {
        nodeId,
        error: error.message
      });
    }
  }

  /**
   * Execute read query with automatic replica selection
   */
  async executeReadQuery<T = any>(query: (prisma: PrismaClient) => Promise<T>): Promise<T> {
    const connection = await this.getReadConnection();
    const nodeId = this.getNodeIdForConnection(connection);
    
    try {
      const result = await query(connection);
      return result;
    } finally {
      await this.returnConnection(connection, nodeId);
    }
  }

  /**
   * Execute write query on primary
   */
  async executeWriteQuery<T = any>(query: (prisma: PrismaClient) => Promise<T>): Promise<T> {
    const connection = await this.getWriteConnection();
    const nodeId = this.getNodeIdForConnection(connection);
    
    try {
      const result = await query(connection);
      return result;
    } finally {
      await this.returnConnection(connection, nodeId);
    }
  }

  /**
   * Execute transaction (always on primary)
   */
  async executeTransaction<T = any>(query: (prisma: PrismaClient) => Promise<T>): Promise<T> {
    const connection = await this.getWriteConnection();
    const nodeId = this.getNodeIdForConnection(connection);
    
    try {
      const result = await connection.$transaction(query);
      return result;
    } finally {
      await this.returnConnection(connection, nodeId);
    }
  }

  /**
   * Get node ID for connection (simplified)
   */
  private getNodeIdForConnection(connection: PrismaClient): string {
    // In a real implementation, you'd track this more carefully
    // For now, we'll use a simple approach
    for (const [nodeId, pool] of this.pools) {
      if (pool.connections.includes(connection)) {
        return nodeId;
      }
    }
    return 'unknown';
  }

  /**
   * Start health checking for all nodes
   */
  private startHealthChecks() {
    this.healthCheckInterval = setInterval(async () => {
      await this.performHealthChecks();
    }, this.HEALTH_CHECK_INTERVAL);
  }

  /**
   * Perform health checks on all nodes
   */
  private async performHealthChecks() {
    for (const [nodeId, node] of this.nodes) {
      try {
        await this.checkNodeHealth(node);
      } catch (error) {
        logger.error('Health check failed', {
          nodeId,
          error: error.message
        });
      }
    }
  }

  /**
   * Check health of a single node
   */
  private async checkNodeHealth(node: ClusterNode): Promise<void> {
    const pool = this.pools.get(node.id);
    
    if (!pool || pool.connections.length === 0) {
      node.status = 'unhealthy';
      return;
    }

    try {
      const connection = pool.connections[0];
      const startTime = Date.now();
      
      await connection.$queryRaw`SELECT 1`;
      
      const responseTime = Date.now() - startTime;
      node.lastHealthCheck = new Date();
      
      // Check replication lag for replicas
      if (node.type === 'replica') {
        node.lag = await this.getReplicationLag(connection);
        
        if (node.lag > this.REPLICATION_LAG_THRESHOLD) {
          node.status = 'readonly';
          logger.warn('Replica lag too high', {
            nodeId: node.id,
            lag: node.lag
          });
        } else {
          node.status = 'healthy';
        }
      } else {
        node.status = 'healthy';
      }
      
      logger.debug('Node health check passed', {
        nodeId: node.id,
        responseTime,
        lag: node.lag
      });
      
    } catch (error) {
      node.status = 'unhealthy';
      node.lastHealthCheck = new Date();
      
      logger.error('Node health check failed', {
        nodeId: node.id,
        error: error.message
      });
    }
  }

  /**
   * Get replication lag for replica
   */
  private async getReplicationLag(connection: PrismaClient): Promise<number> {
    try {
      // This is a simplified approach
      // In PostgreSQL, you'd query pg_stat_replication or pg_last_xact_replay_timestamp
      const result = await connection.$queryRaw<Array<{ lag: number }>>`
        SELECT EXTRACT(EPOCH FROM (NOW() - pg_last_xact_replay_timestamp())) * 1000 as lag
      `;
      
      return result[0]?.lag || 0;
    } catch (error) {
      logger.warn('Failed to get replication lag', { error: error.message });
      return 0;
    }
  }

  /**
   * Get cluster statistics
   */
  getClusterStatistics(): {
    totalNodes: number;
    healthyNodes: number;
    unhealthyNodes: number;
    totalConnections: number;
    availableConnections: number;
    averageLag: number;
  } {
    const nodes = Array.from(this.nodes.values());
    const pools = Array.from(this.pools.values());
    
    const healthyNodes = nodes.filter(node => node.status === 'healthy').length;
    const unhealthyNodes = nodes.filter(node => node.status === 'unhealthy').length;
    
    const totalConnections = pools.reduce((sum, pool) => sum + pool.connections.length, 0);
    const availableConnections = pools.reduce((sum, pool) => sum + pool.available.length, 0);
    
    const replicaLags = nodes
      .filter(node => node.type === 'replica' && node.lag !== undefined)
      .map(node => node.lag!);
    
    const averageLag = replicaLags.length > 0 
      ? replicaLags.reduce((sum, lag) => sum + lag, 0) / replicaLags.length 
      : 0;

    return {
      totalNodes: nodes.length,
      healthyNodes,
      unhealthyNodes,
      totalConnections,
      availableConnections,
      averageLag
    };
  }

  /**
   * Stop health checking and cleanup
   */
  async stop() {
    if (this.healthCheckInterval) {
      clearInterval(this.healthCheckInterval);
      this.healthCheckInterval = null;
    }

    // Close all connections
    for (const pool of this.pools.values()) {
      for (const connection of pool.connections) {
        await connection.$disconnect();
      }
    }

    this.pools.clear();
    this.nodes.clear();
    
    logger.info('Database cluster stopped');
  }
}

// Create singleton instance
export const databaseCluster = new DatabaseCluster();

export default DatabaseCluster;
