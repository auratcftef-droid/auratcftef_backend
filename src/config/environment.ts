import dotenv from 'dotenv';

// Load environment variables
dotenv.config();

interface Config {
  // Server
  port: number;
  nodeEnv: string;

  // Database
  databaseUrl: string;

  // JWT
  jwtSecret: string;
  jwtExpiresIn: string;
  jwtRefreshSecret: string;
  jwtRefreshExpiresIn: string;

  // Email
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  smtpPass: string;

  // Redis
  redisUrl: string;

  // File Upload
  maxFileSize: number;
  uploadPath: string;

  // Rate Limiting
  rateLimitWindowMs: number;
  rateLimitMaxRequests: number;

  // CORS
  corsOrigin: string;

  // Logging
  logLevel: string;
  logFile: string;

  // Payment
  stripeSecretKey: string;
  stripeWebhookSecret: string;

  // AI
  openaiApiKey: string;
}

const requiredEnvVars = [
  'DATABASE_URL',
  'JWT_SECRET',
  'JWT_REFRESH_SECRET'
];

// Validate required environment variables
const missingEnvVars = requiredEnvVars.filter(envVar => !process.env[envVar]);
if (missingEnvVars.length > 0 && process.env.NODE_ENV === 'production') {
  console.error(`Missing required environment variables: ${missingEnvVars.join(', ')}`);
  process.exit(1);
}

// Enforce minimum JWT secret presence and length to prevent weak secret attacks
const jwtSecret = process.env.JWT_SECRET;
const jwtRefreshSecret = process.env.JWT_REFRESH_SECRET;

if (!jwtSecret || jwtSecret.trim() === '') {
  console.error('❌ SECURITY ALERT: JWT_SECRET is missing or empty in your environment variables.');
  console.error('👉 Fix: Add JWT_SECRET to your .env.local file. Generate one using: openssl rand -hex 32');
  process.exit(1);
}

if (!jwtRefreshSecret || jwtRefreshSecret.trim() === '') {
  console.error('❌ SECURITY ALERT: JWT_REFRESH_SECRET is missing or empty in your environment variables.');
  console.error('👉 Fix: Add JWT_REFRESH_SECRET to your .env.local file. Generate one using: openssl rand -hex 32');
  process.exit(1);
}

if (process.env.NODE_ENV === 'production') {
  if (jwtSecret.length < 32 || jwtRefreshSecret.length < 32) {
    console.error('❌ SECURITY ALERT: JWT secrets must be at least 32 characters in production.');
    process.exit(1);
  }
}

export const config: Config = {
  // Server
  port: parseInt(process.env.PORT || '3001', 10),
  nodeEnv: process.env.NODE_ENV || 'development',

  // Database
  databaseUrl: process.env.DATABASE_URL || 'postgresql://localhost:5432/tcf_tef_db',

  // JWT (Strict enforcement — no fallbacks)
  jwtSecret: jwtSecret,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d', // Note: Make sure generating token uses this config
  jwtRefreshSecret: jwtRefreshSecret,
  jwtRefreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '30d',

  // Email
  smtpHost: process.env.SMTP_HOST || 'smtp.gmail.com',
  smtpPort: parseInt(process.env.SMTP_PORT || '587', 10),
  smtpUser: process.env.SMTP_USER || '',
  smtpPass: process.env.SMTP_PASS || '',

  // Redis
  redisUrl: process.env.REDIS_URL || 'redis://localhost:6379',

  // File Upload
  maxFileSize: parseInt(process.env.MAX_FILE_SIZE || '0', 10), // No limit
  uploadPath: process.env.UPLOAD_PATH || 'uploads/',

  // Rate Limiting
  rateLimitWindowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS || '900000', 10), // 15 minutes
  rateLimitMaxRequests: parseInt(process.env.RATE_LIMIT_MAX_REQUESTS || (process.env.NODE_ENV === 'development' ? '10000' : '1000'), 10),

  // CORS
  corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:3000',

  // Logging
  logLevel: process.env.LOG_LEVEL || 'info',
  logFile: process.env.LOG_FILE || 'logs/app.log',

  // Payment
  stripeSecretKey: process.env.STRIPE_SECRET_KEY || '',
  stripeWebhookSecret: process.env.STRIPE_WEBHOOK_SECRET || '',

  // AI
  openaiApiKey: process.env.OPENAI_API_KEY || ''
};

// Log configuration (excluding sensitive data)
console.log('Configuration loaded:', {
  port: config.port,
  nodeEnv: config.nodeEnv,
  databaseUrl: config.databaseUrl ? '[CONFIGURED]' : '[NOT CONFIGURED]',
  jwtSecret: '[CONFIGURED]',
  corsOrigin: config.corsOrigin,
  logLevel: config.logLevel
});
