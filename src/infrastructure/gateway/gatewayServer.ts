import express from 'express';
import { apiGateway } from './apiGateway';
import { serviceDiscovery } from '../discovery/serviceDiscovery';
import { logger } from '@shared/utils/logger';
import { config } from '@config/environment';

/**
 * API Gateway Server
 * Starts the API Gateway with all Phase 2 infrastructure components
 */

class GatewayServer {
  private app: express.Application;
  private port: number;

  constructor() {
    this.app = express();
    this.port = parseInt(process.env.API_GATEWAY_PORT || '3000', 10);
    this.setupMiddleware();
    this.setupRoutes();
  }

  private setupMiddleware() {
    // Basic middleware
    this.app.use(express.json({ limit: '10mb' }));
    this.app.use(express.urlencoded({ extended: true }));

    // Request logging
    this.app.use((req, res, next) => {
      logger.info('Gateway Request', {
        method: req.method,
        path: req.path,
        ip: req.ip,
        userAgent: req.get('User-Agent'),
        timestamp: new Date().toISOString()
      });
      next();
    });
  }

  private setupRoutes() {
    // Service discovery endpoint
    this.app.get('/gateway/services', (req, res) => {
      const services = serviceDiscovery.listServices();
      const statistics = serviceDiscovery.getStatistics();
      
      res.json({
        gateway: {
          version: '1.0.0',
          status: 'healthy',
          timestamp: new Date().toISOString()
        },
        services,
        statistics
      });
    });

    // Health check
    this.app.get('/gateway/health', (req, res) => {
      const statistics = serviceDiscovery.getStatistics();
      
      res.json({
        service: 'api-gateway',
        status: 'healthy',
        timestamp: new Date().toISOString(),
        port: this.port,
        statistics
      });
    });

    // Service health check
    this.app.get('/gateway/services/:serviceName/health', (req, res) => {
      const { serviceName } = req.params;
      const instances = serviceDiscovery.discover(serviceName);
      
      if (instances.length === 0) {
        return res.status(404).json({
          error: 'Service not found',
          serviceName
        });
      }

      res.json({
        serviceName,
        healthyInstances: instances.length,
        instances: instances.map(instance => ({
          id: instance.id,
          host: instance.host,
          port: instance.port,
          status: instance.status,
          lastHealthCheck: instance.lastHealthCheck,
          version: instance.version
        }))
      });
    });

    // Use API Gateway for all other routes
    this.app.use('/', apiGateway.getApp());
  }

  public start() {
    this.app.listen(this.port, () => {
      logger.info('API Gateway Server started', {
        port: this.port,
        environment: process.env.NODE_ENV || 'development'
      });

      console.log(`🚀 API Gateway Server running on port ${this.port}`);
      console.log(`📊 Health check: http://localhost:${this.port}/gateway/health`);
      console.log(`🔍 Service discovery: http://localhost:${this.port}/gateway/services`);
      console.log(`🎯 API Gateway ready to route requests!`);
    });
  }

  public getApp() {
    return this.app;
  }
}

// Create and start gateway server
const gatewayServer = new GatewayServer();

// Start server if this file is run directly
if (require.main === module) {
  gatewayServer.start();
}

export default GatewayServer;
