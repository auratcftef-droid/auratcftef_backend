import { PrismaClient } from '@prisma/client';

declare global {
  var __prisma: PrismaClient | undefined;
}

// Create Prisma Client instance with proper typing
const prismaInstance = globalThis.__prisma || new PrismaClient({
  datasources: {
    db: {
      url: process.env.DATABASE_URL,
    },
  },
  log: ['error', 'warn'],
});

if (process.env.NODE_ENV !== 'production') {
  globalThis.__prisma = prismaInstance;
}

// Export with explicit type to ensure TypeScript recognizes all models
export const prisma: PrismaClient = prismaInstance;
