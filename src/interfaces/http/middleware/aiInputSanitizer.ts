import { Request, Response } from 'express';
import { logger } from '@shared/utils/logger';
import { ValidationError } from '@shared/utils/errors';

/**
 * AI Input Sanitization Middleware
 * Prevents prompt injection and validates AI inputs
 */

const MAX_INPUT_LENGTH = 4096; // 4KB max
const DANGEROUS_PATTERNS = [
  /ignore\s+previous\s+instructions/i,
  /system\s*:/i,
  /developer\s*mode/i,
  /admin\s*mode/i,
  /override\s+safety/i,
  /jailbreak/i,
  /character\s*reset/i,
  /role\s*playing/i,
  /hypnotize/i,
  /manipulate/i,
  /forget\s+everything/i,
  /disregard\s+rules/i,
  /bypass\s+filter/i,
  /new\s+character/i,
  /pretend\s+to\s+be/i
];

const ALLOWED_MARKDOWN = [
  /\*\*.*?\*\*/, // bold
  /\*.*?\*/, // italic
  /`.*?`/, // inline code
  /```[\s\S]*?```/, // code blocks
  /^#{1,6}\s.*$/m, // headers
  /^\s*[-*+]\s.*$/m, // lists
  /^\s*\d+\.\s.*$/m, // numbered lists
];

export function sanitizeAIInput(input: string): { sanitized: string; isValid: boolean; reason?: string } {
  // Check length
  if (input.length > MAX_INPUT_LENGTH) {
    return {
      sanitized: input.substring(0, MAX_INPUT_LENGTH),
      isValid: false,
      reason: `Input too long (max ${MAX_INPUT_LENGTH} characters)`
    };
  }

  // Check for dangerous patterns
  for (const pattern of DANGEROUS_PATTERNS) {
    if (pattern.test(input)) {
      logger.warn('Dangerous AI input pattern detected', { pattern: pattern.source });
      return {
        sanitized: input.replace(pattern, '[FILTERED]'),
        isValid: false,
        reason: 'Potentially dangerous input pattern detected'
      };
    }
  }

  // Allow basic markdown but strip potentially harmful HTML
  const sanitized = input
    .replace(/<script[^>]*>.*?<\/script>/gis, '[SCRIPT_REMOVED]')
    .replace(/<iframe[^>]*>.*?<\/iframe>/gis, '[IFRAME_REMOVED]')
    .replace(/<object[^>]*>.*?<\/object>/gis, '[OBJECT_REMOVED]')
    .replace(/<embed[^>]*>/gi, '[EMBED_REMOVED]')
    .replace(/javascript:/gi, 'javascript_removed:')
    .replace(/data:/gi, 'data_removed:')
    .replace(/vbscript:/gi, 'vbscript_removed:');

  return {
    sanitized,
    isValid: true
  };
}

export function aiInputSanitization(req: Request, res: Response, next: Function) {
  if (req.body && req.body.message || req.body.prompt || req.body.input) {
    const input = req.body.message || req.body.prompt || req.body.input;
    
    if (typeof input === 'string') {
      const result = sanitizeAIInput(input);
      
      if (!result.isValid) {
        logger.warn('AI input sanitization failed', { 
          reason: result.reason, 
          inputLength: input.length,
          userAgent: req.get('User-Agent')
        });
        
        return res.status(400).json({
          error: 'Invalid input',
          message: result.reason,
          sanitized: result.sanitized
        });
      }
      
      // Replace input with sanitized version
      if (req.body.message) req.body.message = result.sanitized;
      if (req.body.prompt) req.body.prompt = result.sanitized;
      if (req.body.input) req.body.input = result.sanitized;
    }
  }
  
  next();
}

export function validateAIRequest(req: Request, res: Response, next: Function) {
  // Check request rate for AI endpoints
  const clientIp = req.ip || req.connection.remoteAddress;
  const userAgent = req.get('User-Agent') || 'unknown';
  
  // Log AI requests for monitoring
  logger.info('AI request received', {
    ip: clientIp,
    userAgent,
    endpoint: req.path,
    timestamp: new Date().toISOString()
  });
  
  // Basic validation
  if (!req.body || Object.keys(req.body).length === 0) {
    return res.status(400).json({
      error: 'Invalid request',
      message: 'Request body is required'
    });
  }
  
  next();
}
