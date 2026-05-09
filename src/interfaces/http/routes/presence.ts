import express, { Request, Response } from 'express';
import { authenticate } from '@interfaces/http/middleware/auth';
import { PresenceService } from '@domain/use-cases/PresenceService';
import { logger } from '@shared/utils/logger';

const router = express.Router();
const presenceService = new PresenceService();

/**
 * @route POST /api/presence/heartbeat
 * @desc Send heartbeat to maintain online presence
 * @access Private
 */
router.post('/heartbeat', authenticate, async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;
    const { status = 'online' } = req.body;

    if (!userId) {
      return res.status(401).json({
        success: false,
        error: { message: 'Authentication required' }
      });
    }

    await presenceService.heartbeat(userId, status);

    res.json({
      success: true,
      data: {
        user_id: userId,
        status: 'online',
        timestamp: new Date().toISOString()
      },
      message: 'Heartbeat received'
    });
  } catch (error: any) {
    logger.error('Heartbeat error:', error);
    res.status(500).json({
      success: false,
      error: { message: 'Failed to process heartbeat' }
    });
  }
});

/**
 * @route POST /api/presence/offline
 * @desc Mark user as offline (explicit logout)
 * @access Private
 */
router.post('/offline', authenticate, async (req: Request, res: Response) => {
  try {
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({
        success: false,
        error: { message: 'Authentication required' }
      });
    }

    await presenceService.setOffline(userId);

    res.json({
      success: true,
      data: {
        user_id: userId,
        status: 'offline',
        timestamp: new Date().toISOString()
      },
      message: 'User marked as offline'
    });
  } catch (error: any) {
    logger.error('Set offline error:', error);
    res.status(500).json({
      success: false,
      error: { message: 'Failed to mark user as offline' }
    });
  }
});

/**
 * @route GET /api/presence/status/:userId
 * @desc Get presence status for a specific user
 * @access Private
 */
router.get('/status/:userId', authenticate, async (req: Request, res: Response) => {
  try {
    const { userId } = req.params;
    const requestingUserId = req.user?.id;

    if (!requestingUserId) {
      return res.status(401).json({
        success: false,
        error: { message: 'Authentication required' }
      });
    }

    const presence = await presenceService.getUserPresence(userId);

    res.json({
      success: true,
      data: presence
    });
  } catch (error: any) {
    logger.error('Get presence status error:', error);
    res.status(500).json({
      success: false,
      error: { message: 'Failed to get presence status' }
    });
  }
});

/**
 * @route POST /api/presence/batch-status
 * @desc Get presence status for multiple users
 * @access Private
 */
router.post('/batch-status', authenticate, async (req: Request, res: Response) => {
  try {
    const { userIds } = req.body;
    const requestingUserId = req.user?.id;

    if (!requestingUserId) {
      return res.status(401).json({
        success: false,
        error: { message: 'Authentication required' }
      });
    }

    if (!Array.isArray(userIds) || userIds.length === 0) {
      return res.status(400).json({
        success: false,
        error: { message: 'Invalid user IDs array' }
      });
    }

    const statusMap = await presenceService.getUsersOnlineStatus(userIds);
    
    // Convert Map to object for JSON response
    const statusObject: Record<string, boolean> = {};
    statusMap.forEach((isOnline, userId) => {
      statusObject[userId] = isOnline;
    });

    res.json({
      success: true,
      data: statusObject
    });
  } catch (error: any) {
    logger.error('Batch presence status error:', error);
    res.status(500).json({
      success: false,
      error: { message: 'Failed to get batch presence status' }
    });
  }
});

/**
 * @route GET /api/presence/online-users
 * @desc Get all currently online users
 * @access Private (admin only)
 */
router.get('/online-users', authenticate, async (req: Request, res: Response) => {
  try {
    const user = req.user;
    
    // Only allow admins to see all online users
    if (user?.role !== 'ADMIN' && user?.role !== 'SENIOR_MANAGER') {
      return res.status(403).json({
        success: false,
        error: { message: 'Admin access required' }
      });
    }

    const onlineUsers = await presenceService.getOnlineUsers();

    res.json({
      success: true,
      data: {
        online_users: onlineUsers,
        count: onlineUsers.length,
        timestamp: new Date().toISOString()
      }
    });
  } catch (error: any) {
    logger.error('Get online users error:', error);
    res.status(500).json({
      success: false,
      error: { message: 'Failed to get online users' }
    });
  }
});

export default router;
