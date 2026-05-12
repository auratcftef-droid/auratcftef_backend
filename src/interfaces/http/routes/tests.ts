import { Router, Request, Response, NextFunction } from 'express';
import { TestController } from '@interfaces/http/controllers/testController';
import { validate, validateParams, testSchemas, commonSchemas } from '@interfaces/http/middleware/validation';
import { prisma } from '@infrastructure/prisma/connection';
import { authenticate, requireManager, optionalAuthenticate } from '@interfaces/http/middleware/auth';
import { requireQuota } from '../middleware/requirePlan';
import { logger } from '@shared/utils/logger';

const router = Router();

/**
 * @route   GET /api/tests/health
 * @desc    Test service health check
 * @access  Public
 */
router.get('/health', TestController.healthCheck);

/**
 * @route   GET /api/tests
 * @desc    Get all tests with pagination and filtering
 * @access  Public (with optional authentication for personalized data)
 */
router.get('/', optionalAuthenticate, TestController.getAllTests);

/**
 * @route   POST /api/tests
 * @desc    Create a new test (Manager/Admin only)
 * @access  Private (Manager+)
 */
router.post('/', authenticate, requireManager, validate(testSchemas.create), TestController.createTest);

/**
 * @route   GET /api/tests/attempts
 * @desc    Get user's test attempts
 * @access  Private
 */
router.get('/attempts', authenticate, TestController.getUserTestAttempts);

/**
 * @route   GET /api/tests/history
 * @desc    Get comprehensive test history with progression (Tâche 3.1)
 * @access  Private
 */
router.get('/history', authenticate, TestController.getUserTestHistory);

/**
 * @route   GET /api/tests/created
 * @desc    Get tests created by user (Manager/Admin only)
 * @access  Private (Manager+)
 */
router.get('/created', authenticate, requireManager, TestController.getUserCreatedTests);

/**
 * @route   GET /api/tests/:testId
 * @desc    Get test by ID
 * @access  Public (with optional authentication for personalized data)
 */
router.get('/:testId',
  optionalAuthenticate,
  validateParams({ testId: commonSchemas.id }),
  TestController.getTestById
);

/**
 * @route   DELETE /api/tests/:testId
 * @desc    Delete a test (Manager/Admin only)
 * @access  Private (Manager+)
 */
router.delete('/:testId',
  authenticate,
  requireManager,
  validateParams({ testId: commonSchemas.id }),
  TestController.deleteTest
);

/**
 * @route   POST /api/tests/:testId/start
 * @desc    Start a test attempt
 * @access  Private
 */
router.post('/:testId/start',
  authenticate,
  requireQuota('TEST'),
  validateParams({ testId: commonSchemas.id }),
  TestController.startTest
);

/**
 * @route   POST /api/tests/submit
 * @desc    Submit test answers
 * @access  Private
 */
router.post('/submit',
  authenticate,
  validate(testSchemas.submitAnswers),
  TestController.submitTest
);

/**
 * @route   GET /api/tests/attempts/:attemptId
 * @desc    Get test attempt details
 * @access  Private
 */
router.get('/attempts/:attemptId',
  authenticate,
  validateParams({ attemptId: commonSchemas.id }),
  TestController.getTestAttemptDetails
);

/**
 * @route   GET /api/tests/attempts/:attemptId/analysis
 * @desc    Get comprehensive test analysis
 * @access  Private
 */
router.get('/attempts/:attemptId/analysis',
  authenticate,
  validateParams({ attemptId: commonSchemas.id }),
  TestController.getTestAnalysis
);

/**
 * @route   POST /api/tests/:testId/questions
 * @desc    Add questions to a test (Manager/Admin only)
 * @access  Private (Manager+)
 */
router.post('/:testId/questions',
  authenticate,
  requireManager,
  validateParams({ testId: commonSchemas.id }),
  TestController.addQuestionsToTest
);

/**
 * @route   GET /api/tests/:testId/questions
 * @desc    Get questions for a test
 * @access  Private (Manager+)
 */
router.get('/:testId/questions',
  authenticate,
  requireManager,
  validateParams({ testId: commonSchemas.id }),
  TestController.getTestQuestions
);

/**
 * @route   PUT /api/tests/:testId/questions/:questionId
 * @desc    Update a test question (Manager/Admin only)
 * @access  Private (Manager+)
 */
router.put('/:testId/questions/:questionId',
  authenticate,
  requireManager,
  validateParams({ testId: commonSchemas.id, questionId: commonSchemas.id }),
  TestController.updateTestQuestion
);

/**
 * @route   DELETE /api/tests/:testId/questions/:questionId
 * @desc    Delete a test question (Manager/Admin only)
 * @access  Private (Manager+)
 */
router.delete('/:testId/questions/:questionId',
  authenticate,
  requireManager,
  validateParams({ testId: commonSchemas.id, questionId: commonSchemas.id }),
  TestController.deleteTestQuestion
);

/**
 * @route   POST /api/tests/:testId/upload
 * @desc    Upload test file (Manager/Admin only)
 * @access  Private (Manager+)
 */
router.post('/:testId/upload',
  authenticate,
  requireManager,
  validateParams({ testId: commonSchemas.id }),
  TestController.uploadTestFile
);

/**
 * @route   GET /api/tests/results/:testId
 * @desc    Get test results with correct answers
 * @access  Private
 */
router.get('/results/:testId',
  authenticate,
  validateParams({ testId: commonSchemas.id }),
  TestController.getTestResults
);

/**
 * @route PUT /api/tests/:id/levels-subscriptions
 * @desc Update test levels and subscriptions
 * @access Private (Admin, Senior Manager, Junior Manager)
 */
router.put('/:id/levels-subscriptions',
  authenticate,
  requireManager,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const { levels, subscriptions } = req.body;

      if (!levels || !subscriptions || !Array.isArray(levels) || !Array.isArray(subscriptions)) {
        return res.status(400).json({
          success: false,
          message: 'Levels and subscriptions must be arrays'
        });
      }

      // Note: This route may need to be implemented in ContentManagementService
      // For now, return an error or implement the functionality
      return res.status(501).json({
        success: false,
        message: 'This functionality is not yet implemented'
      });
    } catch (error) {
      next(error);
    }
  }
);

export { router as testRoutes };
