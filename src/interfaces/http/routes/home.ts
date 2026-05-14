import { Router } from 'express'
import { authenticate } from '@interfaces/http/middleware/auth'
import { HomeController } from '@interfaces/http/controllers/homeController'

const router = Router()

// Get user dashboard data
router.get('/dashboard', authenticate, HomeController.getDashboardData)

// Get AI-generated messages (greeting, motivation, weather)
router.get('/ai-messages', authenticate, HomeController.getAIMessages)

// Get user study session data
router.get('/study-session', authenticate, HomeController.getStudySession)

// Start study session
router.post('/study-session/start', authenticate, HomeController.startStudySession)

// Stop (pause) study session
router.post('/study-session/stop', authenticate, HomeController.stopStudySession)

// Resume study session
router.post('/study-session/resume', authenticate, HomeController.resumeStudySession)

// Complete (finish) study session
router.post('/study-session/complete', authenticate, HomeController.completeStudySession)

// Reset study session
router.post('/study-session/reset', authenticate, HomeController.resetStudySession)

// Get study session history
router.get('/study-sessions/history', authenticate, HomeController.getStudySessionHistory)

// Get user's days on platform
router.get('/days-on-platform', authenticate, HomeController.getDaysOnPlatform)

// Get regional time for user
router.get('/regional-time', authenticate, HomeController.getRegionalTime)

export default router
