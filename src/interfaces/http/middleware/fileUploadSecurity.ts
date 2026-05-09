import { Request, Response } from 'express';
import { logger } from '@shared/utils/logger';
import { ValidationError, ForbiddenError } from '@shared/utils/errors';
import { FileUploadService } from '@domain/use-cases/FileUploadService';
import { prisma } from '@infrastructure/prisma/connection';
import path from 'path';
import fs from 'fs/promises';

/**
 * File Upload Security Middleware
 * Implements ClamAV scanning, magic number validation, and quota checking
 */

const MAX_FILE_SIZE = 5 * 1024 * 1024 * 1024; // 5GB for managers/admins
const MAX_FILE_SIZE_PUBLIC = 100 * 1024 * 1024; // 100MB for regular users
const ALLOWED_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'application/pdf',
  'text/plain',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  // Video formats for managers/admins
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'video/x-msvideo', // .avi
  'video/x-ms-wmv',  // .wmv
  'application/x-mpegURL', // .m3u8
  'video/MP2T' // .ts
];

const DANGEROUS_EXTENSIONS = [
  '.exe', '.bat', '.cmd', '.com', '.pif', '.scr', '.vbs', '.js', '.jar',
  '.php', '.asp', '.aspx', '.jsp', '.sh', '.ps1', '.py', '.rb', '.pl',
  '.msi', '.deb', '.rpm', '.dmg', '.app', '.pkg', '.zip', '.rar', '.tar', '.gz'
];

// Magic numbers for file type validation
const MAGIC_NUMBERS = {
  'image/jpeg': [0xFF, 0xD8, 0xFF],
  'image/png': [0x89, 0x50, 0x4E, 0x47],
  'image/gif': [0x47, 0x49, 0x46],
  'image/webp': [0x52, 0x49, 0x46, 0x46],
  'application/pdf': [0x25, 0x50, 0x44, 0x46],
  'text/plain': null, // Text files don't have reliable magic numbers
  'application/msword': [0xD0, 0xCF, 0x11, 0xE0],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': [0x50, 0x4B, 0x03, 0x04]
};

async function scanWithClamAV(filePath: string): Promise<{ clean: boolean; threat?: string }> {
  try {
    const { exec } = require('child_process');
    const { promisify } = require('util');
    const execAsync = promisify(exec);
    
    // Check if ClamAV is installed
    try {
      await execAsync('which clamscan');
    } catch {
      logger.warn('ClamAV not installed - skipping virus scan');
      return { clean: true };
    }
    
    const { stdout, stderr } = await execAsync(`clamscan --no-summary ${filePath}`);
    
    if (stdout.includes('FOUND')) {
      const threat = stdout.split('FOUND')[0].trim();
      return { clean: false, threat };
    }
    
    return { clean: true };
  } catch (error) {
    logger.error('ClamAV scan failed', { error, filePath });
    // Fail secure - if scan fails, don't allow the file
    return { clean: false, threat: 'Scan failed' };
  }
}

async function validateMagicNumbers(filePath: string, expectedMimeType: string): Promise<boolean> {
  if (!MAGIC_NUMBERS[expectedMimeType]) {
    return true; // Skip validation for types without magic numbers
  }
  
  try {
    const buffer = await fs.readFile(filePath);
    const fileMagic = Array.from(buffer.slice(0, 8));
    const expectedMagic = MAGIC_NUMBERS[expectedMimeType];
    
    if (!expectedMagic) return true;
    
    return expectedMagic.every((byte, index) => fileMagic[index] === byte);
  } catch (error) {
    logger.error('Magic number validation failed', { error, filePath });
    return false;
  }
}

function checkFileExtension(filename: string): boolean {
  const ext = path.extname(filename).toLowerCase();
  return !DANGEROUS_EXTENSIONS.includes(ext);
}

async function checkUserQuota(userId: string, currentFileSize: number): Promise<boolean> {
  try {
    // Simplified quota check - in production, implement proper storage tracking
    const QUOTA_LIMITS = {
      FREE: 100 * 1024 * 1024,      // 100MB
      ESSENTIAL: 500 * 1024 * 1024,  // 500MB
      PREMIUM: 1024 * 1024 * 1024    // 1GB
    };
    
    // Get user's subscription tier (this would come from your user service)
    const userTier = await getUserSubscriptionTier(userId);
    const quotaLimit = QUOTA_LIMITS[userTier] || QUOTA_LIMITS.FREE;
    
    // For now, just check if single file is within quota
    // In production, track total usage across all files
    return currentFileSize <= quotaLimit;
  } catch (error) {
    logger.error('Quota check failed', { error, userId });
    return false; // Fail secure
  }
}

async function getUserSubscriptionTier(userId: string): Promise<'FREE' | 'ESSENTIAL' | 'PREMIUM'> {
  // This would typically call your User Service
  // For now, default to FREE tier
  return 'FREE';
}

async function getUserRole(userId: string): Promise<'STUDENT' | 'MANAGER' | 'ADMIN'> {
  try {
    // Get user role from database
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { role: true }
    });
    
    return user?.role as 'STUDENT' | 'MANAGER' | 'ADMIN' || 'STUDENT';
  } catch (error) {
    logger.error('Failed to get user role', { error, userId });
    return 'STUDENT'; // Fail secure
  }
}

async function getMaxFileSizeForUser(userId: string): Promise<number> {
  const role = await getUserRole(userId);
  
  // Managers and admins can upload up to 5GB
  if (role === 'MANAGER' || role === 'ADMIN') {
    return MAX_FILE_SIZE; // 5GB
  }
  
  // Regular users limited to 100MB
  return MAX_FILE_SIZE_PUBLIC; // 100MB
}

async function canUploadVideo(userId: string): Promise<boolean> {
  const role = await getUserRole(userId);
  return role === 'MANAGER' || role === 'ADMIN';
}

export async function fileUploadSecurity(req: Request, res: Response, next: Function) {
  try {
    if (!req.file) {
      return next();
    }
    
    const { file } = req;
    const userId = req.user?.id || req.body.userId;
    
    if (!userId) {
      return res.status(401).json({
        error: 'Unauthorized',
        message: 'User ID required for file upload'
      });
    }
    
    // 1. Check file size (role-based)
    const maxFileSize = await getMaxFileSizeForUser(userId);
    if (file.size > maxFileSize) {
      await fs.unlink(file.path); // Clean up
      const maxSizeMB = maxFileSize / (1024 * 1024);
      return res.status(413).json({
        error: 'File too large',
        message: `Maximum file size is ${maxSizeMB}MB for your role`
      });
    }

    // 2. Check file extension
    if (!checkFileExtension(file.originalname)) {
      await fs.unlink(file.path); // Clean up
      return res.status(400).json({
        error: 'Invalid file type',
        message: 'File extension not allowed'
      });
    }

    // 3. Check MIME type and video permissions
    const isVideo = file.mimetype.startsWith('video/');
    if (isVideo) {
      const canUpload = await canUploadVideo(userId);
      if (!canUpload) {
        await fs.unlink(file.path); // Clean up
        return res.status(403).json({
          error: 'Video upload not allowed',
          message: 'Only managers and admins can upload videos'
        });
      }
    }

    if (!ALLOWED_MIME_TYPES.includes(file.mimetype)) {
      await fs.unlink(file.path); // Clean up
      return res.status(400).json({
        error: 'Invalid file type',
        message: 'MIME type not allowed'
      });
    }
    
    // 4. Validate magic numbers
    const isValidMagicNumber = await validateMagicNumbers(file.path, file.mimetype);
    if (!isValidMagicNumber) {
      await fs.unlink(file.path); // Clean up
      return res.status(400).json({
        error: 'Invalid file',
        message: 'File content does not match its type'
      });
    }
    
    // 5. Check user quota
    const withinQuota = await checkUserQuota(userId, file.size);
    if (!withinQuota) {
      await fs.unlink(file.path); // Clean up
      return res.status(429).json({
        error: 'Quota exceeded',
        message: 'Storage quota exceeded'
      });
    }
    
    // 6. Virus scan with ClamAV
    const scanResult = await scanWithClamAV(file.path);
    if (!scanResult.clean) {
      await fs.unlink(file.path); // Clean up
      logger.warn('Malicious file upload blocked', {
        userId,
        filename: file.originalname,
        threat: scanResult.threat
      });
      
      return res.status(400).json({
        error: 'Malicious file detected',
        message: 'File contains malicious content'
      });
    }
    
    logger.info('File upload security checks passed', {
      userId,
      filename: file.originalname,
      size: file.size,
      mimetype: file.mimetype
    });
    
    next();
  } catch (error) {
    logger.error('File upload security error', { error });
    
    // Clean up file if it exists
    if (req.file) {
      try {
        await fs.unlink(req.file.path);
      } catch (cleanupError) {
        logger.error('Failed to clean up file', { error: cleanupError });
      }
    }
    
    return res.status(500).json({
      error: 'Upload failed',
      message: 'Security validation failed'
    });
  }
}
