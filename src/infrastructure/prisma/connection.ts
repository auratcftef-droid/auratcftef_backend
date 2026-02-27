import { PrismaClient } from '@prisma/client';
import { logger } from '@shared/utils/logger';

// Global variable to store Prisma client instance
declare global {
  var __prisma: PrismaClient | undefined;
}

// Handle SSL certificate issues for Aiven cloud database
if (process.env.NODE_ENV === 'development') {
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
}

// Create Prisma client instance with connection pool settings
const createPrismaClient = (): PrismaClient => {
  // Enhance DATABASE_URL with connection pool parameters if not already present
  let databaseUrl = process.env.DATABASE_URL;
  if (databaseUrl && !databaseUrl.includes('connection_limit')) {
    try {
      const url = new URL(databaseUrl);
      if (!url.searchParams.has('connection_limit')) {
        url.searchParams.set('connection_limit', '20');
      }
      if (!url.searchParams.has('pool_timeout')) {
        url.searchParams.set('pool_timeout', '30');
      }
      if (!url.searchParams.has('connect_timeout')) {
        url.searchParams.set('connect_timeout', '10');
      }
      databaseUrl = url.toString();
    } catch (e) {
      // If URL parsing fails, use original DATABASE_URL
      logger.warn('Failed to parse DATABASE_URL for connection pool settings', e);
    }
  }

  return new PrismaClient({
    datasources: {
      db: {
        url: databaseUrl,
      },
    },
    log: [
      {
        emit: 'event',
        level: 'query',
      },
      {
        emit: 'event',
        level: 'error',
      },
      {
        emit: 'event',
        level: 'info',
      },
      {
        emit: 'event',
        level: 'warn',
      },
    ],
  });
};

// Use global variable in development to prevent multiple instances
const prisma = globalThis.__prisma || createPrismaClient();

if (process.env.NODE_ENV === 'development') {
  globalThis.__prisma = prisma;
}

// Event listeners for logging (commented out due to TypeScript issues)
// prisma.$on('query', (e) => {
//   logger.debug('Database Query', {
//     query: e.query,
//     params: e.params,
//     duration: `${e.duration}ms`,
//     timestamp: e.timestamp
//   });
// });

// prisma.$on('error', (e) => {
//   logger.error('Database Error', {
//     message: e.message,
//     target: e.target,
//     timestamp: e.timestamp
//   });
// });

// prisma.$on('info', (e) => {
//   logger.info('Database Info', {
//     message: e.message,
//     target: e.target,
//     timestamp: e.timestamp
//   });
// });

// prisma.$on('warn', (e) => {
//   logger.warn('Database Warning', {
//     message: e.message,
//     target: e.target,
//     timestamp: e.timestamp
//   });
// });

// Connection test function with retry logic
export const testDatabaseConnection = async (maxRetries = 3): Promise<boolean> => {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      await prisma.$queryRaw`SELECT 1`;
      logger.info('Database connection successful');
      return true;
    } catch (error: any) {
      const isConnectionError = error?.code === 'P1001' || 
                                error?.code === 'P1008' || 
                                error?.message?.includes('Can\'t reach database server');
      
      if (isConnectionError && attempt < maxRetries) {
        const delay = Math.min(1000 * Math.pow(2, attempt - 1), 5000);
        logger.warn(`Database connection attempt ${attempt}/${maxRetries} failed, retrying in ${delay}ms...`, error?.message);
        await new Promise(resolve => setTimeout(resolve, delay));
        continue;
      }
      
      logger.error('Database connection failed', error);
      return false;
    }
  }
  return false;
};

// Graceful shutdown
export const disconnectDatabase = async (): Promise<void> => {
  try {
    await prisma.$disconnect();
    logger.info('Database disconnected successfully');
  } catch (error) {
    logger.error('Error disconnecting from database', error);
  }
};

// Handle process termination
process.on('beforeExit', async () => {
  await disconnectDatabase();
});

process.on('SIGINT', async () => {
  await disconnectDatabase();
  process.exit(0);
});

process.on('SIGTERM', async () => {
  await disconnectDatabase();
  process.exit(0);
});

export { prisma };
export default prisma;
