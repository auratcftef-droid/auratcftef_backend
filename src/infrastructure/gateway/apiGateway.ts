import express from 'express';
import { createProxyMiddleware } from 'http-proxy-middleware';
import { logger } from '@shared/utils/logger';
import { config } from '@config/environment';

/**
 * API Gateway Implementation (Phase 2)
 * Provides request routing, rate limiting, authentication, and service discovery
 */

class APIGateway {
  private app: express.Application;
  private services: Map<string, any> = new Map();
  private serviceRegistry: Map<string, { port: number; health: string; status: string }> = new Map();
  private rateLimiters: Map<string, any> = new Map();

  constructor() {
    this.app = express();
    this.setupMiddleware();
    this.setupRoutes();
    this.registerServices();
  }

  private setupMiddleware() {
    // Basic middleware
    this.app.use(express.json({ limit: '10mb' }));
    this.app.use(express.urlencoded({ extended: true }));

    // Request logging
    this.app.use((req, res, next) => {
      logger.info('API Gateway Request', {
        method: req.method,
        path: req.path,
        ip: req.ip,
        userAgent: req.get('User-Agent'),
        timestamp: new Date().toISOString()
      });
      next();
    });

    // CORS handling - All Vercel dev/prod URLs and local dev ports
    const devVercelUrls = [
      'https://aura-admin-dev.vercel.app',
      'https://auratcf-manager-frontend.vercel.app',
      'https://aura-stud-dev.vercel.app',
    ];
    const prodVercelUrls = [
      'https://aura-admin-platform.vercel.app',
      'https://aura-manager-platform.vercel.app',
      'https://aura-student-platform.vercel.app',
    ];
    const localDevUrls = [
      'http://localhost:3000',
      'http://localhost:3001',
      'http://localhost:3002',
    ];

    this.app.use((req, res, next) => {
      const allowedOrigins = [
        ...localDevUrls,
        ...devVercelUrls,
        ...prodVercelUrls,
        config.corsOrigin,
        process.env.FRONTEND_URL,
        process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : null,
        process.env.NEXT_PUBLIC_VERCEL_URL ? `https://${process.env.NEXT_PUBLIC_VERCEL_URL}` : null,
      ].filter(Boolean);

      const origin = req.headers.origin;
      if (allowedOrigins.includes(origin)) {
        res.header('Access-Control-Allow-Origin', origin);
      }

      res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, PATCH, OPTIONS');
      res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
      res.header('Access-Control-Allow-Credentials', 'true');

      if (req.method === 'OPTIONS') {
        res.sendStatus(200);
        return;
      }

      next();
    });
  }

  private setupRoutes() {
    // Health check
    this.app.get('/health', (req, res) => {
      res.json({
        service: 'api-gateway',
        status: 'healthy',
        timestamp: new Date().toISOString(),
        services: Array.from(this.serviceRegistry.keys())
      });
    });

    // Service routes
    this.setupServiceRoutes();

    // 404 handler
    this.app.use((req, res) => {
      res.status(404).json({
        error: 'Not Found',
        message: `Route ${req.method} ${req.path} not found`,
        availableServices: Array.from(this.serviceRegistry.keys())
      });
    });

    // Error handler
    this.app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
      logger.error('API Gateway Error', {
        error: err.message,
        stack: err.stack,
        path: req.path,
        method: req.method
      });

      res.status(500).json({
        error: 'Internal Server Error',
        message: 'An error occurred while processing your request'
      });
    });
  }

  private setupServiceRoutes() {
    // Auth Service Routes
    this.app.use('/api/v1/auth', this.createServiceProxy('auth-service', 4001));
    this.app.use('/api/auth', this.createServiceProxy('auth-service', 4001));

    // User Service Routes
    this.app.use('/api/v1/users', this.createServiceProxy('user-service', 4002));
    this.app.use('/api/users', this.createServiceProxy('user-service', 4002));

    // Content Service Routes
    this.app.use('/api/v1/content', this.createServiceProxy('content-service', 4003));
    this.app.use('/api/content', this.createServiceProxy('content-service', 4003));

    // Course Service Routes
    this.app.use('/api/v1/courses', this.createServiceProxy('course-service', 4004));
    this.app.use('/api/courses', this.createServiceProxy('course-service', 4004));

    // Payment Service Routes
    this.app.use('/api/v1/payments', this.createServiceProxy('payment-service', 4005));
    this.app.use('/api/payments', this.createServiceProxy('payment-service', 4005));

    // AI Service Routes
    this.app.use('/api/v1/ai', this.createServiceProxy('ai-service', 4006));
    this.app.use('/api/ai', this.createServiceProxy('ai-service', 4006));

    // File Upload Service Routes
    this.app.use('/api/v1/files', this.createServiceProxy('media-service', 4007));
    this.app.use('/api/files', this.createServiceProxy('media-service', 4007));

    // Admin Service Routes
    this.app.use('/api/v1/admin', this.createServiceProxy('admin-service', 4008));
    this.app.use('/api/admin', this.createServiceProxy('admin-service', 4008));

    // Manager Service Routes
    this.app.use('/api/v1/manager', this.createServiceProxy('manager-service', 4009));
    this.app.use('/api/manager', this.createServiceProxy('manager-service', 4009));

    // Messaging Service Routes
    this.app.use('/api/v1/messages', this.createServiceProxy('messaging-service', 4010));
    this.app.use('/api/messages', this.createServiceProxy('messaging-service', 4010));

    // Analytics Service Routes
    this.app.use('/api/v1/analytics', this.createServiceProxy('analytics-service', 4011));
    this.app.use('/api/analytics', this.createServiceProxy('analytics-service', 4011));
  }

  private createServiceProxy(serviceName: string, port: number) {
    const target = `http://localhost:${port}`;

    const proxy = createProxyMiddleware({
      target,
      changeOrigin: true,
      pathRewrite: (path, req) => {
        // Remove /api/v1 or /api prefix
        return path.replace(/^\/api(\/v1)?/, '');
      },
      onProxyReq: (proxyReq, req, res) => {
        logger.info('Proxying request', {
          serviceName,
          target,
          originalPath: req.path,
          rewrittenPath: proxyReq.path,
          method: req.method
        });

        // Add service identification headers
        proxyReq.setHeader('X-Gateway-Service', serviceName);
        proxyReq.setHeader('X-Gateway-Request-ID', this.generateRequestId());
        proxyReq.setHeader('X-Forwarded-For', req.ip);
        proxyReq.setHeader('X-Forwarded-Proto', req.protocol);
      },
      onProxyRes: (proxyRes, req, res) => {
        logger.info('Proxy response', {
          serviceName,
          statusCode: proxyRes.statusCode,
          path: req.path
        });

        // Add gateway response headers
        if (proxyRes.headers) {
          proxyRes.headers['X-Gateway-Service'] = serviceName;
          proxyRes.headers['X-Gateway-Version'] = '1.0.0';
        }
      },
      onError: (err, req, res) => {
        logger.error('Proxy error', {
          serviceName,
          error: err.message,
          path: req.path
        });

        if (!res.headersSent) {
          res.status(503).json({
            error: 'Service Unavailable',
            message: `${serviceName} is currently unavailable`,
            service: serviceName
          });
        }
      }
    } as any); // Type assertion to handle middleware options

    this.services.set(serviceName, { target, port, proxy });
    return proxy;
  }

  private registerServices() {
    // Service registry - in production, this would be dynamic
    const services = [
      { name: 'auth-service', port: 4001, health: '/health' },
      { name: 'user-service', port: 4002, health: '/health' },
      { name: 'content-service', port: 4003, health: '/health' },
      { name: 'course-service', port: 4004, health: '/health' },
      { name: 'payment-service', port: 4005, health: '/health' },
      { name: 'ai-service', port: 4006, health: '/health' },
      { name: 'media-service', port: 4007, health: '/health' },
      { name: 'admin-service', port: 4008, health: '/health' },
      { name: 'manager-service', port: 4009, health: '/health' },
      { name: 'messaging-service', port: 4010, health: '/health' },
      { name: 'analytics-service', port: 4011, health: '/health' }
    ];

    services.forEach(service => {
      this.serviceRegistry.set(service.name, {
        port: service.port,
        health: service.health,
        status: 'unknown'
      });
    });

    // Start health checking
    this.startHealthChecks();
  }

  private async startHealthChecks() {
    setInterval(async () => {
      for (const [serviceName, serviceInfo] of this.serviceRegistry) {
        try {
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 5000);

          const response = await fetch(`http://localhost:${serviceInfo.port}${serviceInfo.health || '/health'}`, {
            method: 'GET',
            signal: controller.signal
          });

          clearTimeout(timeoutId);

          if (response.ok) {
            serviceInfo.status = 'healthy';
          } else {
            serviceInfo.status = 'unhealthy';
          }
        } catch (error) {
          serviceInfo.status = 'unreachable';
          logger.warn('Service health check failed', {
            serviceName,
            port: serviceInfo.port,
            error: error instanceof Error ? error.message : String(error)
          });
        }
      }
    }, 30000); // Check every 30 seconds
  }

  private generateRequestId(): string {
    return `req_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
  }

  public start(port: number = 3000) {
    this.app.listen(port, () => {
      logger.info('API Gateway started', {
        port,
        services: Array.from(this.serviceRegistry.keys()),
        environment: process.env.NODE_ENV || 'development'
      });

      console.log(`🚀 API Gateway running on port ${port}`);
      console.log(`📊 Health check: http://localhost:${port}/health`);
      console.log(`Registered services: ${Array.from(this.serviceRegistry.keys()).join(', ')}`);
    });
  }

  public getApp() {
    return this.app;
  }
}

// Create and export gateway instance
export const apiGateway = new APIGateway();

// Start gateway if this file is run directly
if (require.main === module) {
  const port = parseInt(process.env.API_GATEWAY_PORT || '3000', 10);
  apiGateway.start(port);
}

export default APIGateway;
