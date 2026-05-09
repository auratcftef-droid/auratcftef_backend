import { Request, Response } from 'express';
import { logger } from '@shared/utils/logger';

/**
 * Service Discovery Implementation
 * Provides dynamic service registration and discovery for microservices
 */

interface ServiceInstance {
  id: string;
  name: string;
  host: string;
  port: number;
  protocol: 'http' | 'https';
  health: string;
  version: string;
  tags: string[];
  metadata: Record<string, any>;
  registeredAt: Date;
  lastHealthCheck: Date;
  status: 'healthy' | 'unhealthy' | 'unknown';
}

interface ServiceRegistry {
  [serviceName: string]: ServiceInstance[];
}

class ServiceDiscovery {
  private registry: ServiceRegistry = {};
  private healthCheckInterval: NodeJS.Timeout | null = null;
  private readonly HEALTH_CHECK_INTERVAL = 30000; // 30 seconds

  constructor() {
    this.startHealthChecks();
  }

  /**
   * Register a new service instance
   */
  registerService(instance: Omit<ServiceInstance, 'id' | 'registeredAt' | 'lastHealthCheck' | 'status'>): string {
    const id = `${instance.name}-${instance.host}-${instance.port}-${Date.now()}`;
    const serviceInstance: ServiceInstance = {
      ...instance,
      id,
      registeredAt: new Date(),
      lastHealthCheck: new Date(),
      status: 'unknown'
    };

    if (!this.registry[instance.name]) {
      this.registry[instance.name] = [];
    }

    this.registry[instance.name].push(serviceInstance);

    logger.info('Service registered', {
      serviceId: id,
      serviceName: instance.name,
      host: instance.host,
      port: instance.port,
      version: instance.version
    });

    return id;
  }

  /**
   * Unregister a service instance
   */
  unregisterService(serviceId: string): boolean {
    for (const serviceName in this.registry) {
      const instances = this.registry[serviceName];
      const index = instances.findIndex(instance => instance.id === serviceId);
      
      if (index !== -1) {
        const removed = instances.splice(index, 1)[0];
        logger.info('Service unregistered', {
          serviceId,
          serviceName: removed.name,
          host: removed.host,
          port: removed.port
        });
        return true;
      }
    }
    return false;
  }

  /**
   * Discover service instances
   */
  discover(serviceName: string, tags?: string[]): ServiceInstance[] {
    const instances = this.registry[serviceName] || [];
    
    if (!tags || tags.length === 0) {
      return instances.filter(instance => instance.status === 'healthy');
    }

    return instances.filter(instance => 
      instance.status === 'healthy' && 
      tags.every(tag => instance.tags.includes(tag))
    );
  }

  /**
   * Get a single healthy service instance (load balancing)
   */
  getServiceInstance(serviceName: string, tags?: string[]): ServiceInstance | null {
    const instances = this.discover(serviceName, tags);
    
    if (instances.length === 0) {
      return null;
    }

    // Simple round-robin load balancing
    // In production, you'd use more sophisticated algorithms
    const randomIndex = Math.floor(Math.random() * instances.length);
    return instances[randomIndex];
  }

  /**
   * Get service URL
   */
  getServiceUrl(serviceName: string, tags?: string[]): string | null {
    const instance = this.getServiceInstance(serviceName, tags);
    
    if (!instance) {
      return null;
    }

    return `${instance.protocol}://${instance.host}:${instance.port}`;
  }

  /**
   * List all registered services
   */
  listServices(): Record<string, { instances: number; healthy: number; versions: string[] }> {
    const result: Record<string, { instances: number; healthy: number; versions: string[] }> = {};
    
    for (const serviceName in this.registry) {
      const instances = this.registry[serviceName];
      const healthyInstances = instances.filter(instance => instance.status === 'healthy');
      const versions = [...new Set(instances.map(instance => instance.version))];
      
      result[serviceName] = {
        instances: instances.length,
        healthy: healthyInstances.length,
        versions
      };
    }
    
    return result;
  }

  /**
   * Start health checking for all services
   */
  private startHealthChecks() {
    this.healthCheckInterval = setInterval(async () => {
      await this.performHealthChecks();
    }, this.HEALTH_CHECK_INTERVAL);
  }

  /**
   * Perform health checks on all registered services
   */
  private async performHealthChecks() {
    for (const serviceName in this.registry) {
      const instances = this.registry[serviceName];
      
      await Promise.all(
        instances.map(async (instance) => {
          try {
            await this.checkServiceHealth(instance);
          } catch (error) {
            logger.error('Health check failed', {
              serviceId: instance.id,
              serviceName: instance.name,
              error: error.message
            });
          }
        })
      );
    }
  }

  /**
   * Check health of a single service instance
   */
  private async checkServiceHealth(instance: ServiceInstance): Promise<void> {
    const healthUrl = `${instance.protocol}://${instance.host}:${instance.port}${instance.health}`;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 5000);

    try {
      const response = await fetch(healthUrl, {
        method: 'GET',
        signal: controller.signal,
        headers: {
          'User-Agent': 'ServiceDiscovery/1.0'
        }
      });

      clearTimeout(timeoutId);

      if (response.ok) {
        instance.status = 'healthy';
        instance.lastHealthCheck = new Date();
      } else {
        instance.status = 'unhealthy';
        logger.warn('Service health check failed', {
          serviceId: instance.id,
          serviceName: instance.name,
          statusCode: response.status
        });
      }
    } catch (error) {
      instance.status = 'unhealthy';
      instance.lastHealthCheck = new Date();
      
      if (error.name === 'AbortError') {
        logger.warn('Service health check timeout', {
          serviceId: instance.id,
          serviceName: instance.name
        });
      } else {
        logger.error('Service health check error', {
          serviceId: instance.id,
          serviceName: instance.name,
          error: error.message
        });
      }
    }
  }

  /**
   * Stop health checking
   */
  stopHealthChecks() {
    if (this.healthCheckInterval) {
      clearInterval(this.healthCheckInterval);
      this.healthCheckInterval = null;
    }
  }

  /**
   * Get service statistics
   */
  getStatistics(): {
    totalServices: number;
    totalInstances: number;
    healthyInstances: number;
    unhealthyInstances: number;
    servicesByStatus: Record<string, number>;
  } {
    let totalInstances = 0;
    let healthyInstances = 0;
    let unhealthyInstances = 0;
    const servicesByStatus: Record<string, number> = {};

    for (const serviceName in this.registry) {
      const instances = this.registry[serviceName];
      totalInstances += instances.length;
      
      const healthy = instances.filter(instance => instance.status === 'healthy').length;
      const unhealthy = instances.filter(instance => instance.status === 'unhealthy').length;
      
      healthyInstances += healthy;
      unhealthyInstances += unhealthy;
      
      servicesByStatus[serviceName] = healthy;
    }

    return {
      totalServices: Object.keys(this.registry).length,
      totalInstances,
      healthyInstances,
      unhealthyInstances,
      servicesByStatus
    };
  }
}

// Create singleton instance
export const serviceDiscovery = new ServiceDiscovery();

// Register default services (in production, these would register themselves)
export function registerDefaultServices() {
  const defaultServices = [
    {
      name: 'auth-service',
      host: 'localhost',
      port: 4001,
      protocol: 'http' as const,
      health: '/health',
      version: '1.0.0',
      tags: ['auth', 'security'],
      metadata: { description: 'Authentication service' }
    },
    {
      name: 'user-service',
      host: 'localhost',
      port: 4002,
      protocol: 'http' as const,
      health: '/health',
      version: '1.0.0',
      tags: ['user', 'profile'],
      metadata: { description: 'User management service' }
    },
    {
      name: 'content-service',
      host: 'localhost',
      port: 4003,
      protocol: 'http' as const,
      health: '/health',
      version: '1.0.0',
      tags: ['content', 'cms'],
      metadata: { description: 'Content management service' }
    },
    {
      name: 'course-service',
      host: 'localhost',
      port: 4004,
      protocol: 'http' as const,
      health: '/health',
      version: '1.0.0',
      tags: ['course', 'learning'],
      metadata: { description: 'Course management service' }
    },
    {
      name: 'payment-service',
      host: 'localhost',
      port: 4005,
      protocol: 'http' as const,
      health: '/health',
      version: '1.0.0',
      tags: ['payment', 'billing'],
      metadata: { description: 'Payment processing service' }
    },
    {
      name: 'ai-service',
      host: 'localhost',
      port: 4006,
      protocol: 'http' as const,
      health: '/health',
      version: '1.0.0',
      tags: ['ai', 'ml'],
      metadata: { description: 'AI and ML service' }
    },
    {
      name: 'media-service',
      host: 'localhost',
      port: 4007,
      protocol: 'http' as const,
      health: '/health',
      version: '1.0.0',
      tags: ['media', 'file'],
      metadata: { description: 'Media and file service' }
    },
    {
      name: 'admin-service',
      host: 'localhost',
      port: 4008,
      protocol: 'http' as const,
      health: '/health',
      version: '1.0.0',
      tags: ['admin', 'management'],
      metadata: { description: 'Admin management service' }
    },
    {
      name: 'manager-service',
      host: 'localhost',
      port: 4009,
      protocol: 'http' as const,
      health: '/health',
      version: '1.0.0',
      tags: ['manager', 'operations'],
      metadata: { description: 'Manager service' }
    },
    {
      name: 'messaging-service',
      host: 'localhost',
      port: 4010,
      protocol: 'http' as const,
      health: '/health',
      version: '1.0.0',
      tags: ['messaging', 'communication'],
      metadata: { description: 'Messaging service' }
    },
    {
      name: 'analytics-service',
      host: 'localhost',
      port: 4011,
      protocol: 'http' as const,
      health: '/health',
      version: '1.0.0',
      tags: ['analytics', 'reporting'],
      metadata: { description: 'Analytics service' }
    }
  ];

  defaultServices.forEach(service => {
    serviceDiscovery.registerService(service);
  });

  logger.info('Default services registered', {
    count: defaultServices.length,
    services: defaultServices.map(s => s.name)
  });
}

// Initialize default services
registerDefaultServices();

export default ServiceDiscovery;
