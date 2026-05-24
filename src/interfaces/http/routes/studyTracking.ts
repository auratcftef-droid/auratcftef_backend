import { Router } from 'express';
import { authenticate } from '@interfaces/http/middleware/auth';
import { StudyTrackingService } from '@domain/use-cases/StudyTrackingService';
import { logger } from '@shared/utils/logger';

const router = Router();

/**
 * @route   POST /api/study/start
 * @desc    Start a new study session
 * @access  Private
 */
router.post('/start', authenticate, async (req, res) => {
  try {
    const userId = req.user!.userId;
    const { activityType, activityId, activityName } = req.body;

    if (!activityType || !activityName) {
      return res.status(400).json({
        success: false,
        error: { message: 'activityType and activityName are required', code: 'VALIDATION_ERROR' }
      });
    }

    const result = await StudyTrackingService.startSession({
      userId,
      activityType,
      activityId,
      activityName
    });

    if (result.success) {
      res.status(201).json(result);
    } else {
      res.status(400).json(result);
    }
  } catch (error) {
    logger.error('Error in POST /study/start', { error });
    res.status(500).json({
      success: false,
      error: { message: 'Failed to start study session', code: 'INTERNAL_ERROR' }
    });
  }
});

/**
 * @route   POST /api/study/end
 * @desc    End a study session
 * @access  Private
 */
router.post('/end', authenticate, async (req, res) => {
  try {
    const userId = req.user!.userId;
    const { sessionId } = req.body;

    if (!sessionId) {
      return res.status(400).json({
        success: false,
        error: { message: 'sessionId is required', code: 'VALIDATION_ERROR' }
      });
    }

    const result = await StudyTrackingService.endSession({
      userId,
      sessionId
    });

    if (result.success) {
      res.json(result);
    } else {
      res.status(400).json(result);
    }
  } catch (error) {
    logger.error('Error in POST /study/end', { error });
    res.status(500).json({
      success: false,
      error: { message: 'Failed to end study session', code: 'INTERNAL_ERROR' }
    });
  }
});

/**
 * @route   GET /api/study/stats
 * @desc    Get user's study statistics (streak, total time, recent sessions)
 * @access  Private
 */
router.get('/stats', authenticate, async (req, res) => {
  try {
    const userId = req.user!.userId;
    const result = await StudyTrackingService.getUserStudyStats(userId);

    if (result.success) {
      res.json(result);
    } else {
      res.status(400).json(result);
    }
  } catch (error) {
    logger.error('Error in GET /study/stats', { error });
    res.status(500).json({
      success: false,
      error: { message: 'Failed to get study stats', code: 'INTERNAL_ERROR' }
    });
  }
});

/**
 * @route   GET /api/study/streak
 * @desc    Get user's current streak only
 * @access  Private
 */
router.get('/streak', authenticate, async (req, res) => {
  try {
    const userId = req.user!.userId;
    const streak = await StudyTrackingService.getCurrentStreak(userId);

    res.json({
      success: true,
      data: { streak },
      message: 'Streak retrieved successfully'
    });
  } catch (error) {
    logger.error('Error in GET /study/streak', { error });
    res.status(500).json({
      success: false,
      error: { message: 'Failed to get streak', code: 'INTERNAL_ERROR' }
    });
  }
});

export { router as studyTrackingRoutes };
