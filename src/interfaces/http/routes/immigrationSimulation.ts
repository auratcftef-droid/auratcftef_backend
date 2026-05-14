import express from 'express';
import { PrismaClient } from '@prisma/client';
import { authenticate, requireRole } from '@interfaces/http/middleware/auth';
import { validate, immigrationSimulationSchemas } from '@interfaces/http/middleware/validation';
import { requestLogger, errorLogger } from '@interfaces/http/middleware/requestLogger';
import { temporaryOrRegularAuth } from '@interfaces/http/middleware/temporaryAuth';
import I18nService, { Language } from '@domain/use-cases/I18nService';
import { checkSimulationLimit, normalizeSubscriptionTier } from '@domain/use-cases/SimulationLimitService';
import ImmigrationSimulationService from '@domain/use-cases/ImmigrationSimulationService';

const router = express.Router();
const prisma = new PrismaClient();

type ImmigrationPlatformStats = {
  totalUsers: number;
  activeUsers: number;
  proSubscribers: number;
  totalImmigrationSimulations: number;
  completedImmigrationSimulations: number;
};

const IMMIGRATION_STATS_CACHE_TTL_MS = 60_000;
let immigrationStatsCache: { data: ImmigrationPlatformStats; expiresAt: number } | null = null;

const getImmigrationPlatformStats = async (): Promise<ImmigrationPlatformStats> => {
  const now = Date.now();
  if (immigrationStatsCache && immigrationStatsCache.expiresAt > now) {
    return immigrationStatsCache.data;
  }

  const [
    totalUsers,
    activeUsers,
    proSubscribers,
    totalImmigrationSimulations,
    completedImmigrationSimulations
  ] = await Promise.all([
    prisma.user.count(),
    prisma.user.count({ where: { status: 'ACTIVE' } }),
    prisma.subscription.count({
      where: {
        status: 'ACTIVE',
        tier: 'PRO'
      }
    }),
    prisma.immigrationSimulation.count(),
    prisma.immigrationSimulation.count({
      where: { status: 'COMPLETED' }
    })
  ]);

  const data: ImmigrationPlatformStats = {
    totalUsers,
    activeUsers,
    proSubscribers,
    totalImmigrationSimulations,
    completedImmigrationSimulations
  };

  immigrationStatsCache = {
    data,
    expiresAt: now + IMMIGRATION_STATS_CACHE_TTL_MS
  };

  return data;
};

const filterValidImmigrationSimulations = (simulations: any[] = []) => {
  return simulations
    .filter(sim => {
      if (!sim.scheduledDate) {
        return true;
      }
      const date = new Date(sim.scheduledDate);
      return !isNaN(date.getTime());
    })
    .map(sim => ({
      ...sim,
      scheduledDate: sim.scheduledDate ? new Date(sim.scheduledDate).toISOString() : null
    }));
};

// STUDENT ROUTES

/**
 * @route GET /api/immigration-simulation/history
 * @desc Get user's immigration simulation history (with dynamic status correction)
 * @access Private (Student)
 */
router.get('/history', authenticate, async (req, res) => {
  try {
    // Check both id and userId for compatibility - prioritize userId from JWT
    const userId = (req as any).user?.userId || req.user?.id;

    if (!userId) {
      console.error(' No userId found in token (immigration history):', {
        user: req.user,
        hasId: !!req.user?.id,
        hasUserId: !!(req as any).user?.userId
      });
      return res.status(401).json({
        success: false,
        message: 'User ID not found in token'
      });
    }

    // OPTIMIZATION: Check cache first (like voice simulations)
    const { cacheService } = await import('@domain/use-cases/CacheService');
    const cacheKey = `immigration-simulations:${userId}`;
    const cached = cacheService.get<any>(cacheKey);

    if (cached) {
      console.log(' Returning cached immigration simulation history for user:', userId);
      return res.json({
        success: true,
        data: cached,
        cached: true
      });
    }

    console.log('Fetching immigration simulation history for user:', userId);
    // Get user's immigration simulations using the service
    const result = await ImmigrationSimulationService.getUserSimulations(userId);

    console.log("Immigration simulations result:", {
      simulationsCount: Array.isArray(result) ? result.length : 0,
      result: result
    });

    // OPTIMIZATION: Cache the result (like voice simulations)
    cacheService.set(cacheKey, result, 60); // Cache for 60 seconds

    res.json({
      success: true,
      data: result
    });
  } catch (error: any) {
    console.error(' Error getting immigration simulation history:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Failed to fetch immigration simulation history'
    });
  }
});

// Consolidated dashboard overview for immigration simulations
router.get('/dashboard/overview', authenticate, async (req, res) => {
  try {
    const userId = (req as any).user?.userId || req.user.id;
    if (!userId) {
      return res.status(401).json({
        success: false,
        message: 'User ID not found in token'
      });
    }

    const { cacheService } = await import('@domain/use-cases/CacheService');
    const cacheKey = `immigration-dashboard:${userId}`;
    const cached = cacheService.get<any>(cacheKey);
    if (cached) {
      return res.json({
        success: true,
        data: cached,
        cached: true
      });
    }

    const [
      simulationHistory,
      monthlyCount,
      limitInfo,
      activeSubscription,
      platformStats
    ] = await Promise.all([
      ImmigrationSimulationService.getUserSimulations(userId),
      ImmigrationSimulationService.getMonthlySimulationCount(userId),
      checkSimulationLimit(userId),
      prisma.subscription.findFirst({
        where: { userId, status: 'ACTIVE' },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          tier: true,
          status: true,
          currentPeriodEnd: true,
          endDate: true
        }
      }),
      getImmigrationPlatformStats()
    ]);

    const validSimulations = filterValidImmigrationSimulations(
      Array.isArray(simulationHistory) ? simulationHistory : []
    );
    const rawTier = activeSubscription?.tier || limitInfo.subscriptionTier;
    const normalizedTier = normalizeSubscriptionTier(rawTier);
    const hasProAccess = normalizedTier === 'PRO';
    const remainingFreeAttempts = limitInfo.subscriptionTier === 'FREE' ? limitInfo.remaining : 0;
    const accessGranted = hasProAccess || remainingFreeAttempts > 0;

    const now = new Date();
    const daysRemaining = Math.max(
      0,
      Math.ceil((limitInfo.periodEndDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24))
    );

    const overview = {
      simulations: validSimulations,
      usage: {
        monthlyCount: monthlyCount || 0,
        periodStartDate: limitInfo.periodStartDate.toISOString(),
        periodEndDate: limitInfo.periodEndDate.toISOString(),
        daysRemaining
      },
      access: {
        subscriptionTier: normalizedTier,
        accessGranted,
        hasProAccess,
        remainingFreeAttempts,
        limitInfo: {
          canCreate: limitInfo.canCreate,
          remaining: limitInfo.remaining,
          maxSimulations: limitInfo.maxSimulations,
          totalSimulationsUsed: limitInfo.totalSimulationsUsed,
          periodStartDate: limitInfo.periodStartDate.toISOString(),
          periodEndDate: limitInfo.periodEndDate.toISOString()
        }
      },
      subscription: activeSubscription
        ? {
          id: activeSubscription.id,
          tier: normalizeSubscriptionTier(activeSubscription.tier),
          status: activeSubscription.status,
          expiresAt: activeSubscription.currentPeriodEnd || activeSubscription.endDate || null
        }
        : null,
      platformStats
    };

    cacheService.set(cacheKey, overview, 60 * 1000);

    res.json({
      success: true,
      data: overview
    });
  } catch (error: any) {
    console.error(' Error building immigration dashboard:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Failed to load immigration dashboard'
    });
  }
});

/**
 * @route GET /api/immigration-simulation/monthly-count
 * @desc Get user's monthly immigration simulation count (only valid simulations with AI feedback)
 * @access Private (Student)
 */
router.get('/monthly-count', authenticate, async (req, res) => {
  try {
    const userId = (req as any).user?.userId || req.user.id;

    // Check if user has Pro subscription (immigration is Pro-only)
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { subscriptionTier: true }
    });

    const normalizedTier = normalizeSubscriptionTier(user?.subscriptionTier);
    if (!user || normalizedTier !== 'PRO') {
      return res.status(403).json({
        success: false,
        message: 'Immigration simulations are exclusive to Pro subscribers'
      });
    }

    // Get monthly count using the service
    const monthlyCount = await ImmigrationSimulationService.getMonthlySimulationCount(userId);
    const limit = 2;
    const remaining = Math.max(0, limit - monthlyCount);

    res.json({
      success: true,
      data: {
        monthlyCount,
        limit,
        remaining,
        subscriptionTier: user.subscriptionTier
      }
    });
  } catch (error: any) {
    console.error('Error getting monthly count:', error);
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

/**
 * @route POST /api/immigration-simulation/create
 * @desc Create new immigration simulation
 * @access Private (Student)
 */
router.post('/create',
  requestLogger,
  authenticate,
  validate(immigrationSimulationSchemas.create),
  async (req, res) => {
    try {
      const userId = req.user.id;
      const { country, immigrationType, level, personalInfo, voicePreference, bookingType, scheduledDate, questionsData } = req.body;
      const language = I18nService.getLanguageFromRequest(req);

      // Map frontend topics to backend immigration types
      const topicMap: { [key: string]: string } = {
        'immigration': 'skilled_worker',
        'school': 'student',
        'work': 'work_permit',
        'relocation': 'family_reunification'
      };

      // Map country codes (CANADA -> canada)
      const normalizedCountry = country?.toLowerCase() || '';
      const mappedImmigrationType = topicMap[immigrationType] || immigrationType || 'skilled_worker';

      // Check if user has Pro subscription
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { subscriptionTier: true }
      });

      // STRICT LIMIT ENFORCEMENT: Check simulation limit before creating
      const limitCheck = await checkSimulationLimit(userId);

      // Check if user has Pro subscription OR free attempts remaining
      const normalizedTier = normalizeSubscriptionTier(user?.subscriptionTier);
      if (!user || (normalizedTier !== 'PRO' && limitCheck.subscriptionTier !== 'FREE')) {
        return res.status(403).json({
          success: false,
          message: language === 'fr'
            ? 'Les simulations d\'immigration sont réservées aux abonnés Pro'
            : 'Immigration simulations are exclusive to Pro subscribers'
        });
      }

      // Also check if limit is reached (for all users)
      if (!limitCheck.canCreate) {
        return res.status(403).json({
          success: false,
          message: language === 'fr'
            ? limitCheck.error || `Vous avez atteint votre limite de simulations (${limitCheck.maxSimulations}). Veuillez attendre le prochain cycle de facturation ou améliorer votre abonnement.`
            : limitCheck.error || `You have reached your simulation limit (${limitCheck.maxSimulations}). Please wait for the next billing cycle or upgrade your subscription.`,
          limitReached: true,
          remaining: limitCheck.remaining,
          maxSimulations: limitCheck.maxSimulations
        });
      }

      // Create immigration simulation using the service
      const sessionData = {
        country: normalizedCountry,
        immigrationType: mappedImmigrationType,
        level: level || 'B1',
        personalInfo: personalInfo || {},
        voicePreference: voicePreference || 'france_female_1',
        bookingType: bookingType || 'AUTO',
        scheduledDate: scheduledDate || null,
        questionsData: questionsData || {}
      };

      const simulation = await ImmigrationSimulationService.createImmigrationSession(userId, sessionData);

      res.json({
        success: true,
        data: simulation,
        message: language === 'fr'
          ? 'Simulation d\'immigration créée avec succès'
          : 'Immigration simulation created successfully'
      });
    } catch (error: any) {
      const language = I18nService.getLanguageFromRequest(req);
      console.error('Error creating immigration simulation:', error);
      res.status(400).json({
        success: false,
        message: error.message || (language === 'fr'
          ? 'Erreur lors de la création de la simulation'
          : 'Error creating simulation')
      });
    }
  });

/**
 * @route POST /api/immigration-simulation/start/:id
 * @desc Start an immigration simulation
 * @access Private (Student) or Temporary Token (from email link)
 */
router.post('/start/:id',
  requestLogger,
  temporaryOrRegularAuth('immigration'),
  validate({ params: immigrationSimulationSchemas.params }),
  async (req, res) => {
    try {
      const { id } = req.params;
      // Get userId from either regular auth or temporary auth
      const userId = (req as any).user?.userId || (req as any).user?.id || (req as any).temporaryAuth?.userId;
      const language = I18nService.getLanguageFromRequest(req);

      if (!userId) {
        return res.status(401).json({
          success: false,
          message: language === 'fr'
            ? 'Authentification requise'
            : 'Authentication required'
        });
      }

      // Start the simulation using the service (with race condition protection)
      const result = await ImmigrationSimulationService.startSession(id, userId);

      res.json({
        success: true,
        data: result,
        message: language === 'fr'
          ? 'Simulation d\'immigration démarrée'
          : 'Immigration simulation started'
      });
    } catch (error: any) {
      const language = I18nService.getLanguageFromRequest(req);
      console.error('Error starting immigration simulation:', error);

      // Ensure we always return a proper JSON response, even if error.message is undefined
      const errorMessage = error?.message ||
        error?.toString() ||
        (language === 'fr'
          ? 'Erreur lors du démarrage de la simulation'
          : 'Error starting simulation');

      res.status(400).json({
        success: false,
        message: errorMessage
      });
    }
  });

/**
 * @route POST /api/immigration-simulation/update-call-id/:id
 * @desc Update VAPI call ID for an active session
 * @access Private (Student) or Temporary Token
 */
router.post('/update-call-id/:id', temporaryOrRegularAuth('immigration'), async (req, res) => {
  try {
    const { id } = req.params;
    const { callId } = req.body;
    const userId = (req as any).user?.userId || (req as any).user?.id || (req as any).temporaryAuth?.userId;

    if (!callId) {
      return res.status(400).json({
        success: false,
        message: 'Call ID is required'
      });
    }

    // Validate callId format - reject fake IDs
    if (callId.startsWith('web-call-')) {
      console.warn(' POST /immigration-simulation/update-call-id - Rejected fake callId:', callId);
      return res.status(400).json({
        success: false,
        message: 'Invalid callId format: placeholder IDs are not accepted'
      });
    }

    // Vapi uses UUID format for web calls (e.g., "019a9a64-b0cd-7224-986b-285af959b77a")
    // Accept UUID format (36 chars with dashes) OR legacy call_ prefix format
    const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(callId);
    const isLegacyFormat = callId.startsWith('call_');

    if (!isUUID && !isLegacyFormat) {
      console.warn(' POST /immigration-simulation/update-call-id - Invalid callId format:', callId.substring(0, 20));
      return res.status(400).json({
        success: false,
        message: `Invalid callId format: expected "call_..." but got "${callId.substring(0, 20)}..."`
      });
    }

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required'
      });
    }

    const result = await ImmigrationSimulationService.updateCallId(id, userId, callId);

    res.json({
      success: true,
      data: result,
      message: 'Call ID updated successfully'
    });
  } catch (error: any) {
    console.error('Error updating immigration call ID:', error);
    res.status(400).json({
      success: false,
      message: error.message || 'Failed to update call ID'
    });
  }
});

/**
 * @route POST /api/immigration-simulation/end/:id
 * @desc End an immigration simulation
 * @access Private (Student) or Temporary Token
 */
router.post('/end/:id', temporaryOrRegularAuth('immigration'), async (req, res) => {
  try {
    const { id } = req.params;
    const userId = (req as any).user?.userId || (req as any).user?.id || (req as any).temporaryAuth?.userId;
    const { callId, transcript } = req.body || {};
    const language = I18nService.getLanguageFromRequest(req);

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: language === 'fr'
          ? 'Authentification requise'
          : 'Authentication required'
      });
    }

    // Verify the simulation belongs to the user
    const simulation = await prisma.immigrationSimulation.findFirst({
      where: { id, userId }
    });

    if (!simulation) {
      return res.status(404).json({
        success: false,
        message: language === 'fr'
          ? 'Simulation non trouvée'
          : 'Simulation not found'
      });
    }

    // Complete the simulation using the service
    const result = await ImmigrationSimulationService.completeSession(id, userId, callId, transcript);

    res.json({
      success: true,
      data: result,
      message: language === 'fr'
        ? 'Simulation d\'immigration terminée'
        : 'Immigration simulation completed'
    });
  } catch (error: any) {
    const language = I18nService.getLanguageFromRequest(req);
    console.error('Error ending immigration simulation:', error);
    res.status(400).json({
      success: false,
      message: error.message || (language === 'fr'
        ? 'Erreur lors de la fin de la simulation'
        : 'Error ending simulation')
    });
  }
});

// Alias route to support legacy /finish endpoint
router.post('/finish/:id', temporaryOrRegularAuth('immigration'), async (req, res) => {
  try {
    const { id } = req.params;
    const userId = (req as any).user?.userId || (req as any).user?.id || (req as any).temporaryAuth?.userId;
    const language = I18nService.getLanguageFromRequest(req);

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: language === 'fr'
          ? 'Authentification requise'
          : 'Authentication required'
      });
    }

    const result = await ImmigrationSimulationService.completeSession(id, userId);

    res.json({
      success: true,
      data: result,
      message: language === 'fr'
        ? 'Simulation d\'immigration terminée'
        : 'Immigration simulation completed'
    });
  } catch (error: any) {
    const language = I18nService.getLanguageFromRequest(req);
    console.error('Error finishing immigration simulation:', error);
    res.status(400).json({
      success: false,
      message: error.message || (language === 'fr'
        ? 'Erreur lors de la fin de la simulation'
        : 'Error ending simulation')
    });
  }
});

/**
 * @route DELETE /api/immigration-simulation/cancel/:id
 * @desc Cancel an immigration simulation booking
 * @access Private (Student)
 */
router.delete('/cancel/:id', authenticate, async (req, res) => {
  try {
    const { id } = req.params;
    // Check both id and userId for compatibility - prioritize userId from JWT
    const userId = req.user?.userId || req.user?.id;
    const language = I18nService.getLanguageFromRequest(req);

    if (!userId) {
      console.error(' No userId found in token (immigration cancel):', {
        user: req.user,
        hasId: !!req.user?.id,
        hasUserId: !!req.user?.userId
      });
      return res.status(401).json({
        success: false,
        message: 'User ID not found in token'
      });
    }

    console.log(' Cancel immigration simulation endpoint called:', {
      simulationId: id,
      userId
    });

    const result = await ImmigrationSimulationService.cancelSimulation(id, userId, language);

    res.json({
      success: true,
      data: result,
      message: language === 'fr'
        ? 'Simulation d\'immigration annulée avec succès'
        : 'Immigration simulation cancelled successfully'
    });
  } catch (error: any) {
    const language = I18nService.getLanguageFromRequest(req);
    res.status(400).json({
      success: false,
      message: error.message || (language === 'fr'
        ? 'Erreur lors de l\'annulation'
        : 'Error cancelling simulation')
    });
  }
});

/**
 * @route PUT /api/immigration-simulation/reschedule/:id
 * @desc Reschedule an immigration simulation booking
 * @access Private (Student)
 */
router.put('/reschedule/:id', authenticate, async (req, res) => {
  try {
    const { id } = req.params;
    const { newDate, voicePreference } = req.body;
    // Check both id and userId for compatibility - prioritize userId from JWT
    const userId = req.user?.userId || req.user?.id;
    const language = I18nService.getLanguageFromRequest(req);

    if (!userId) {
      console.error(' No userId found in token (immigration reschedule):', {
        user: req.user,
        hasId: !!req.user?.id,
        hasUserId: !!req.user?.userId
      });
      return res.status(401).json({
        success: false,
        message: 'User ID not found in token'
      });
    }

    if (!newDate) {
      return res.status(400).json({
        success: false,
        message: language === 'fr'
          ? 'Nouvelle date requise'
          : 'New date required'
      });
    }

    console.log(' Reschedule immigration simulation endpoint called:', {
      simulationId: id,
      userId,
      newDate,
      voicePreference
    });

    const result = await ImmigrationSimulationService.rescheduleSimulation(
      id,
      userId,
      new Date(newDate),
      voicePreference,
      language
    );

    res.json({
      success: true,
      data: result,
      message: language === 'fr'
        ? 'Simulation d\'immigration reprogrammée avec succès'
        : 'Immigration simulation rescheduled successfully'
    });
  } catch (error: any) {
    const language = I18nService.getLanguageFromRequest(req);
    res.status(400).json({
      success: false,
      message: error.message || (language === 'fr'
        ? 'Erreur lors de la reprogrammation'
        : 'Error rescheduling simulation')
    });
  }
});

/**
 * @route GET /api/immigration-simulation/:id
 * @desc Get specific immigration simulation
 * @access Private (Student)
 */
/**
 * @route GET /api/immigration-simulation/question-bank/sujets
 * @desc Get all sujets from question bank (shared with voice simulation)
 * @access Private
 */
router.get('/question-bank/sujets', authenticate, async (req, res) => {
  try {
    // Get all question banks where AI extracted content is stored
    // Both voice and immigration simulations can access the same question bank
    const questionBanks = await prisma.questionBank.findMany({
      where: {
        isActive: true,
        OR: [
          { category: 'GENERAL' }, // Voice simulation questions
          { category: 'IMMIGRATION' } // Immigration simulation questions
        ]
      },
      select: {
        id: true,
        title: true,
        extractedQuestions: true,
        level: true,
        category: true,
        createdAt: true
      },
      orderBy: {
        createdAt: 'desc'
      }
    });

    console.log(` Found ${questionBanks.length} question banks for immigration simulation`);

    // Extract sujets from extractedQuestions field
    const allSujets = new Set<string>();

    questionBanks.forEach(bank => {
      if (bank.extractedQuestions && Array.isArray(bank.extractedQuestions)) {
        // Extract question text as sujets
        (bank.extractedQuestions as any[]).forEach((q: any) => {
          if (q.question) {
            allSujets.add(q.question);
          }
        });
      } else if (bank.extractedQuestions && typeof bank.extractedQuestions === 'object') {
        // Handle case where extractedQuestions is an object with questions array
        const data = bank.extractedQuestions as any;
        if (data.questions && Array.isArray(data.questions)) {
          data.questions.forEach((q: any) => {
            if (q.question) {
              allSujets.add(q.question);
            }
          });
        }
      }
    });

    const sujets = Array.from(allSujets);

    console.log(` Found ${sujets.length} sujets from question banks`);

    // If no sujets found, return default ones
    if (sujets.length === 0) {
      const defaultSujets = [
        'Immigration et intégration',
        'Vie quotidienne et culture',
        'Travail et carrière',
        'Éducation et formation',
        'Santé et bien-être',
        'Voyages et tourisme',
        'Technologie et innovation',
        'Environnement et développement durable'
      ];
      return res.json({
        success: true,
        data: {
          sujets: defaultSujets,
          source: 'default',
          message: 'Aucun contenu extrait trouvé - Utilisation des sujets par défaut'
        }
      });
    }

    res.json({
      success: true,
      data: {
        sujets: sujets.sort(),
        source: 'question_banks',
        count: sujets.length,
        message: `${sujets.length} sujets trouvés dans la banque de questions`
      }
    });
  } catch (error: any) {
    console.error('Error fetching sujets:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Failed to fetch sujets'
    });
  }
});

router.get('/:id', authenticate, async (req, res) => {
  try {
    const { id } = req.params;
    // Check both id and userId for compatibility - prioritize userId from JWT
    const userId = req.user?.userId || req.user?.id;

    if (!userId) {
      console.error(' No userId found in token (immigration get):', {
        user: req.user,
        hasId: !!req.user?.id,
        hasUserId: !!req.user?.userId
      });
      return res.status(401).json({
        success: false,
        message: 'User ID not found in token'
      });
    }

    // Get the simulation using the service
    const simulation = await ImmigrationSimulationService.getSession(id, userId);

    res.json({
      success: true,
      data: simulation
    });
  } catch (error: any) {
    console.error('Error getting immigration simulation:', error);
    res.status(404).json({
      success: false,
      message: error.message
    });
  }
});

/**
 * @route POST /api/immigration-simulation/book
 * @desc Book a new immigration simulation (AUTO or MANUAL)
 * @access Private (Student)
 */
router.post('/book', authenticate, async (req, res) => {
  try {
    const userId = req.user?.userId || req.user.id;
    const { 
      bookingType, 
      preferredDates, 
      country, 
      immigrationType, 
      immigrationSubType,
      agentDifficulty,
      level, 
      personalInfo, 
      voicePreference, 
      questionsData 
    } = req.body;
    const language = I18nService.getLanguageFromRequest(req);

    console.log('📋 Immigration booking request:', {
      userId,
      bookingType,
      preferredDates,
      country,
      immigrationType,
      immigrationSubType,
      agentDifficulty,
      level,
      voicePreference,
      hasQuestionsData: !!questionsData
    });

    // Map country codes (CANADA -> canada, belgique -> belgium)
    const rawCountry = country?.toLowerCase() || 'canada';
    const countryAliasMap: { [key: string]: string } = {
      'belgique': 'belgium',
      'be': 'belgium',
      'fr': 'france',
      'ca': 'canada',
    };
    const normalizedCountry = countryAliasMap[rawCountry] || rawCountry;

    // Map frontend topics/dossier types to backend immigration types based on country
    // Frontend sends either: 'immigration', 'school', 'work', 'relocation'
    // OR dossier types: 'campus_france', 'vls_ts', 'peq', 'ptq', 'pli', 'vls_stu'
    let mappedImmigrationType = immigrationType;

    // Common dossier-type mapping (independent of country)
    const dossierTypeMap: { [key: string]: string } = {
      'campus_france': 'student',
      'vls_ts': 'student',
      'vls_stu': 'student',
      'peq': 'student',
      'ptq': 'skilled_worker',
      'pli': 'family_reunification',
    };

    if (dossierTypeMap[immigrationType]) {
      mappedImmigrationType = dossierTypeMap[immigrationType];
    } else if (normalizedCountry === 'canada') {
      const canadaMap: { [key: string]: string } = {
        'immigration': 'skilled_worker',
        'school': 'student',
        'work': 'skilled_worker',
        'relocation': 'family_reunification',
        'family': 'family_reunification'
      };
      mappedImmigrationType = canadaMap[immigrationType] || immigrationType || 'skilled_worker';
    } else if (normalizedCountry === 'france') {
      const franceMap: { [key: string]: string } = {
        'immigration': 'work_permit',
        'school': 'student',
        'work': 'work_permit',
        'relocation': 'family',
        'family': 'family'
      };
      mappedImmigrationType = franceMap[immigrationType] || immigrationType || 'work_permit';
    } else if (normalizedCountry === 'belgium') {
      const belgiumMap: { [key: string]: string } = {
        'immigration': 'work',
        'school': 'student',
        'work': 'work',
        'relocation': 'student',
        'family': 'student'
      };
      mappedImmigrationType = belgiumMap[immigrationType] || immigrationType || 'work';
    } else {
      // Default mapping for unknown countries
      const defaultMap: { [key: string]: string } = {
        'immigration': 'skilled_worker',
        'school': 'student',
        'work': 'work_permit',
        'relocation': 'family_reunification',
        'family': 'family_reunification'
      };
      mappedImmigrationType = defaultMap[immigrationType] || immigrationType || 'skilled_worker';
    }

    // Per-country valid backend types (matches ImmigrationScenarioService scenarios)
    const validTypesByCountry: { [key: string]: string[] } = {
      'canada': ['skilled_worker', 'student', 'family_reunification'],
      'france': ['work_permit', 'student', 'family'],
      'belgium': ['work', 'student'],
    };
    const validForCountry = validTypesByCountry[normalizedCountry] || ['skilled_worker', 'student'];

    // If frontend already sent a valid backend type for this country, prefer it
    if (validForCountry.includes(immigrationType)) {
      mappedImmigrationType = immigrationType;
    }

    // Final safety: if mapped type isn't valid for the country, fallback to 'student'
    if (!validForCountry.includes(mappedImmigrationType)) {
      console.warn(`Mapped type "${mappedImmigrationType}" not valid for country "${normalizedCountry}", falling back to 'student'`);
      mappedImmigrationType = validForCountry.includes('student') ? 'student' : validForCountry[0];
    }

    console.log('🔄 Mapped values:', {
      originalCountry: country,
      normalizedCountry,
      originalImmigrationType: immigrationType,
      mappedImmigrationType
    });

    // Create booking using the service
    const sessionData = {
      country: normalizedCountry,
      immigrationType: mappedImmigrationType,
      level: level || 'B1',
      personalInfo: personalInfo || {},
      voicePreference: voicePreference || 'france_female_1',
      bookingType: bookingType || 'AUTO',
      agentDifficulty: agentDifficulty || 'standard',
      scheduledDate: preferredDates && preferredDates.length > 0 ? new Date(preferredDates[0]) : null,
      questionsData: questionsData || {}
    };

    console.log('📋 Session data prepared:', sessionData);

    const result = await ImmigrationSimulationService.createImmigrationSession(userId, sessionData);

    console.log(' Simulation created successfully:', result?.id);

    res.json({
      success: true,
      data: result,
      message: language === 'fr'
        ? 'Simulation d\'immigration créée avec succès'
        : 'Immigration simulation created successfully'
    });
  } catch (error: any) {
    const language = I18nService.getLanguageFromRequest(req);
    console.error(' Immigration booking error:', {
      message: error.message,
      stack: error.stack,
      name: error.name,
      userId: req.user?.userId || req.user?.id,
      body: req.body
    });

    const errorMessage = error.message && (error.message.includes('immigration.') || error.message.includes('error.'))
      ? error.message
      : (language === 'fr' ? 'Erreur lors de la réservation' : 'Error booking simulation');

    res.status(400).json({
      success: false,
      message: errorMessage,
      error: error.message || 'Unknown error'
    });
  }
});

/**
 * @route GET /api/immigration-simulation/:id
 * @desc Get a single immigration simulation by ID
 * @access Private (Student) or Temporary Token
 */
router.get('/:id', temporaryOrRegularAuth('immigration'), async (req, res) => {
  try {
    const { id } = req.params;
    const userId = (req as any).user?.userId || (req as any).user?.id || (req as any).temporaryAuth?.userId;
    const language = I18nService.getLanguageFromRequest(req);

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required'
      });
    }

    const simulation = await prisma.immigrationSimulation.findFirst({
      where: { id, userId }
    });

    if (!simulation) {
      return res.status(404).json({
        success: false,
        message: language === 'fr'
          ? 'Simulation non trouvée'
          : 'Simulation not found'
      });
    }

    // Dynamic status correction
    let displayStatus = simulation.status as string;
    const scheduledDate = (simulation as any).scheduledDate;
    if (scheduledDate) {
      const now = new Date();
      const scheduledDateObj = new Date(scheduledDate);
      if (simulation.status === 'SCHEDULED' && scheduledDateObj < now) {
        displayStatus = 'EXPIRED';
      } else if (simulation.status === 'EXPIRED' && scheduledDateObj >= now) {
        displayStatus = 'SCHEDULED';
      }
    }

    res.json({
      success: true,
      data: {
        ...simulation,
        status: displayStatus
      }
    });
  } catch (error: any) {
    console.error('Error getting immigration simulation:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Failed to fetch simulation'
    });
  }
});

/**
 * @route DELETE /api/immigration-simulation/delete/:id
 * @desc Delete a cancelled immigration simulation
 * @access Private (Student)
 */
router.delete('/delete/:id', authenticate, async (req, res) => {
  try {
    const { id } = req.params;
    const userId = (req as any).user?.userId || req.user.id;
    const language = I18nService.getLanguageFromRequest(req);

    const result = await (ImmigrationSimulationService as any).deleteImmigrationSimulation(id, userId, language);

    res.json({
      success: true,
      data: result,
      message: language === 'fr'
        ? 'Simulation supprimée avec succès'
        : 'Simulation deleted successfully'
    });
  } catch (error: any) {
    const language = I18nService.getLanguageFromRequest(req);
    res.status(400).json({
      success: false,
      message: error.message || (language === 'fr'
        ? 'Erreur lors de la suppression'
        : 'Error deleting simulation')
    });
  }
});

/**
 * @route POST /api/immigration-simulation/admin/mark-expired
 * @desc Mark all expired immigration sessions (Admin only)
 * @access Private (Senior Manager or Admin)
 */
router.post('/admin/mark-expired', requireRole(['ADMIN', 'SENIOR_MANAGER']), async (req, res) => {
  try {
    const result = await ImmigrationSimulationService.markExpiredSessions();

    res.json({
      success: true,
      data: result,
      message: `Marked ${result.scheduled + result.active} expired immigration sessions`
    });
  } catch (error: any) {
    console.error('Error marking expired immigration sessions:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Failed to mark expired sessions'
    });
  }
});

/**
 * @route POST /api/immigration-simulation/test-email
 * @desc Test email sending for immigration simulations
 * @access Private (for testing)
 */
router.post('/test-email', async (req, res) => {
  try {
    const { email, type } = req.body;
    const testEmail = email || 'periclesngon01@gmail.com';

    console.log(` Testing immigration email to: ${testEmail} (type: ${type})`);

    const { EmailService } = require('@domain/use-cases/emailService');

    let result: any;
    switch (type) {
      case 'confirmation':
        result = await EmailService.sendImmigrationSimulationConfirmationEmail({
          firstName: 'Test',
          email: testEmail,
          country: 'Canada',
          immigrationType: 'Travailleur qualifié',
          scheduledDate: new Date(Date.now() + 3600000), // 1 hour from now
          simulationId: 'test-immigration-123',
          userId: 'test-user-123'
        });
        break;
      case 'cancellation':
        result = await EmailService.sendImmigrationSimulationCancellationEmail({
          firstName: 'Test',
          email: testEmail,
          country: 'Canada',
          immigrationType: 'Travailleur qualifié',
          scheduledDate: new Date(Date.now() + 3600000),
          simulationId: 'test-immigration-123'
        });
        break;
      default:
        return res.status(400).json({
          success: false,
          message: 'Invalid type. Use "confirmation" or "cancellation"'
        });
    }

    if (result) {
      res.json({
        success: true,
        message: `Test ${type} email sent successfully to ${testEmail}`,
        email: testEmail
      });
    } else {
      res.status(500).json({
        success: false,
        message: `Failed to send test ${type} email`
      });
    }
  } catch (error: any) {
    console.error(' Test email error:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Failed to send test email',
      error: error.message
    });
  }
});

// Anti-cheat event recording (tab switch, mic mute, etc.)
// Best-effort logging - never fails the call if logging fails
router.post('/cheat-event/:simulationId', temporaryOrRegularAuth('immigration'), async (req, res) => {
  try {
    const { simulationId } = req.params;
    const { type, count, timestamp } = req.body || {};
    const userId = (req as any).user?.userId || (req as any).user?.id || (req as any).temporaryAuth?.userId;

    if (!simulationId || !type) {
      return res.status(400).json({ success: false, message: 'Missing simulationId or type' });
    }

    // Verify simulation exists and belongs to user
    const sim = await prisma.immigrationSimulation.findFirst({
      where: { id: simulationId, userId: userId || undefined }
    });

    if (!sim) return res.status(404).json({ success: false, message: 'Simulation not found' });

    // Parse existing finalReport or start fresh
    let existing: any = {};
    try {
      if (sim.finalReport) {
        existing = JSON.parse(sim.finalReport);
      }
    } catch { /* ignore parse errors */ }
    const cheatEvents = Array.isArray(existing.cheatEvents) ? existing.cheatEvents : [];
    cheatEvents.push({ type, count: count || 1, timestamp: timestamp || new Date().toISOString() });
    existing.cheatEvents = cheatEvents;

    await prisma.immigrationSimulation.update({
      where: { id: simulationId },
      data: { finalReport: JSON.stringify(existing) }
    });

    return res.json({ success: true });
  } catch (error: any) {
    console.error('Immigration cheat-event logging failed:', error?.message);
    // Never block the simulation - just acknowledge
    return res.json({ success: false, message: 'logged-best-effort' });
  }
});

export default router;
