import express from 'express';
import multer from 'multer';
import path from 'path';
import axios from 'axios';
import { prisma } from '@infrastructure/prisma/connection';
import { JWTService } from '@shared/utils/jwt';
import { authenticate, requireRole } from '@interfaces/http/middleware/auth';
import { temporaryOrRegularAuth } from '@interfaces/http/middleware/temporaryAuth';
import voiceSimulationService from '@domain/use-cases/VoiceSimulationService';
import questionBankService from '@domain/use-cases/QuestionBankService';
import vapiService from '@domain/use-cases/VapiService';
import I18nService, { Language } from '@domain/use-cases/I18nService';
import { checkSimulationLimit } from '@domain/use-cases/SimulationLimitService';

const router = express.Router();

console.log('🔍 VOICE SIMULATION ROUTES: Router initialized');

const TOPIC_CAPTURE_QUESTION_ID = 'immigration_topic_capture';
const TOPIC_CAPTURE_QUESTION_TEXT = "Avant de commencer, pouvez-vous me préciser dans quel pays vous souhaitez immigrer et pour quel projet (travail, études, regroupement familial, etc.) ? Cela m'aidera à adapter l'entretien.";

const IMMIGRATION_COUNTRY_KEYWORDS = [
  { code: 'canada', label: 'Canada', keywords: ['canada', 'québec', 'quebec', 'montreal', 'ottawa'] },
  { code: 'france', label: 'France', keywords: ['france', 'paris', 'lyon', 'marseille'] },
  { code: 'belgium', label: 'Belgique', keywords: ['belgique', 'belgium', 'bruxelles', 'brussels'] }
];

const IMMIGRATION_PURPOSE_KEYWORDS = [
  { key: 'student', label: 'études', keywords: ['étude', 'études', 'étudiant', 'student', 'étudier', 'université', 'ecole', 'école'] },
  { key: 'work', label: 'travail', keywords: ['travail', 'travailler', 'emploi', 'job', 'profession', 'carrière', 'work'] },
  { key: 'family', label: 'famille', keywords: ['famille', 'familial', 'regroupement', 'époux', 'épouse', 'mariage'] },
  { key: 'residency', label: 'installation', keywords: ['installation', 'résider', 'résidence', 'permanent', 'permanente'] }
];

const normalizeImmigrationTopic = (value?: string | null) => {
  if (!value) return null;
  const normalized = value.toLowerCase();
  const map: Record<string, string> = {
    immigration: 'immigration',
    general: 'immigration',
    travail: 'work',
    work: 'work',
    skilled_worker: 'work',
    work_permit: 'work',
    études: 'student',
    etudes: 'student',
    school: 'student',
    student: 'student',
    famille: 'family',
    family: 'family',
    family_reunification: 'family'
  };
  return map[normalized] || normalized;
};

const determineImmigrationTypeFromPurpose = (purpose: string | null, country?: string | null) => {
  if (!purpose) return null;
  const normalizedPurpose = normalizeImmigrationTopic(purpose);
  if (normalizedPurpose === 'student') {
    return 'student';
  }
  if (normalizedPurpose === 'family') {
    return country === 'france' ? 'family' : 'family_reunification';
  }
  if (normalizedPurpose === 'work') {
    if (country === 'france') return 'work_permit';
    if (country === 'belgium') return 'work';
    return 'skilled_worker';
  }
  return null;
};

const deriveImmigrationContextFromResponse = (response: string | undefined) => {
  const text = (response || '').toLowerCase();
  const countryMatch = IMMIGRATION_COUNTRY_KEYWORDS.find(entry =>
    entry.keywords.some(keyword => text.includes(keyword))
  );
  const purposeMatch = IMMIGRATION_PURPOSE_KEYWORDS.find(entry =>
    entry.keywords.some(keyword => text.includes(keyword))
  );

  const topic = purposeMatch?.key || 'immigration';
  const normalizedTopic = normalizeImmigrationTopic(topic) || 'immigration';
  const immigrationType = determineImmigrationTypeFromPurpose(normalizedTopic, countryMatch?.code) || (normalizedTopic === 'immigration' ? 'skilled_worker' : normalizedTopic);

  return {
    topic,
    normalizedTopic,
    immigrationType,
    countryCode: countryMatch?.code || null,
    countryLabel: countryMatch?.label || null,
    reasonLabel: purposeMatch?.label || null
  };
};

type PlatformStats = {
  totalUsers: number;
  activeUsers: number;
  premiumSubscribers: number;
  totalVoiceSimulations: number;
  completedVoiceSimulations: number;
};

const PLATFORM_STATS_CACHE_TTL_MS = 60_000;
let platformStatsCache: { data: PlatformStats; expiresAt: number } | null = null;

const getPlatformStats = async (): Promise<PlatformStats> => {
  const now = Date.now();
  if (platformStatsCache && platformStatsCache.expiresAt > now) {
    return platformStatsCache.data;
  }

  const [
    totalUsers,
    activeUsers,
    premiumSubscribers,
    totalVoiceSimulations,
    completedVoiceSimulations
  ] = await Promise.all([
    prisma.user.count(),
    prisma.user.count({ where: { status: 'ACTIVE' } }),
    prisma.subscription.count({
      where: {
        status: 'ACTIVE',
        tier: { in: ['PREMIUM', 'PRO'] }
      }
    }),
    prisma.voiceSimulation.count(),
    prisma.voiceSimulation.count({ where: { status: 'COMPLETED' } })
  ]);

  const data: PlatformStats = {
    totalUsers,
    activeUsers,
    premiumSubscribers,
    totalVoiceSimulations,
    completedVoiceSimulations
  };

  platformStatsCache = {
    data,
    expiresAt: now + PLATFORM_STATS_CACHE_TTL_MS
  };

  return data;
};

const filterValidSimulations = (simulations: any[] = []) => {
  return simulations
    .filter((sim: any) => {
      if (!sim.scheduledDate) {
        return false;
      }
      const date = new Date(sim.scheduledDate);
      return !isNaN(date.getTime());
    })
    .map(sim => ({
      ...sim,
      scheduledDate: sim.scheduledDate ? new Date(sim.scheduledDate).toISOString() : null
    }));
};

// Configure multer for PDF uploads
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, process.env.UPLOAD_DIR || './uploads');
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    cb(null, 'questionbank-' + uniqueSuffix + path.extname(file.originalname));
  }
});

const upload = multer({
  storage,
  fileFilter: (req, file, cb) => {
    if (file.mimetype === 'application/pdf') {
      cb(null, true);
    } else {
      cb(new Error('Only PDF files are allowed'));
    }
  },
  limits: {
    fileSize: 0 // No limit
  }
});

// PUBLIC ROUTES

// Get VAPI public key for frontend
router.get('/vapi-config', (req, res) => {
  try {
    res.json({
      success: true,
      data: {
        publicKey: vapiService.getPublicKey()
      }
    });
  } catch (error: any) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

// Test endpoint to create a demo simulation
router.post('/test-simulation', async (req, res) => {
  try {
    // Create a test user if not exists
    const testUser = await prisma.user.upsert({
      where: { email: 'test@vapi-demo.com' },
      update: {},
      create: {
        email: 'test@vapi-demo.com',
        firstName: 'Test',
        lastName: 'User',
        role: 'STUDENT',
        status: 'ACTIVE',
        passwordHash: 'test-password'
      }
    });

    // Create a test simulation
    const simulation = await prisma.voiceSimulation.create({
      data: {
        userId: testUser.id,
        scheduledDate: new Date(Date.now() + 60000), // 1 minute from now
        voicePreference: 'MALE',
        status: 'SCHEDULED',
        duration: 300
      }
    });

    // Generate test JWT token
    const token = JWTService.generateAccessToken({
      userId: testUser.id,
      email: testUser.email,
      role: testUser.role,
      subscriptionTier: testUser.subscriptionTier
    });

    res.json({
      success: true,
      data: {
        user: testUser,
        simulation,
        token,
        accessUrl: `http://localhost:3000/voice-simulation/${simulation.id}`
      }
    });
  } catch (error: any) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

// Test email sending
router.post('/test-email', async (req, res) => {
  try {
    const { email, type } = req.body;
    const testEmail = email || 'periclesngon01@gmail.com';

    console.log(`🧪 Testing email to: ${testEmail} (type: ${type})`);

    // Import email service
    const { EmailService } = require('@domain/use-cases/emailService');

    let result: any;
    switch (type) {
      case 'booking':
        result = await EmailService.sendVoiceSimulationBookingEmail({
          email: testEmail,
          userName: 'Pericles Ngon',
          simulation: {
            id: 'test-123',
            scheduledDate: new Date(Date.now() + 3600000), // 1 hour from now
            voicePreference: 'MALE'
          },
          accessUrl: 'http://localhost:3000/voice-simulation/test-123'
        });
        break;
      case 'reminder':
        result = await EmailService.sendVoiceSimulationReminderEmail({
          email: testEmail,
          userName: 'Pericles Ngon',
          simulation: {
            id: 'test-123',
            scheduledDate: new Date(Date.now() + 1800000), // 30 minutes from now
            voicePreference: 'MALE'
          },
          accessUrl: 'http://localhost:3000/voice-simulation/test-123',
          timeRemaining: '30 minutes'
        });
        break;
      case 'results':
        result = await EmailService.sendVoiceSimulationResultsEmail({
          email: testEmail,
          userName: 'Pericles Ngon',
          simulation: {
            id: 'test-123',
            scheduledDate: new Date(),
            voicePreference: 'MALE'
          },
          results: {
            overallScore: 85,
            fluencyScore: 80,
            grammarScore: 90,
            vocabularyScore: 85,
            pronunciationScore: 80,
            coherenceScore: 90,
            feedback: 'Excellent niveau de français ! Votre maîtrise de la langue est impressionnante. Continuez à pratiquer pour maintenir ce niveau élevé.'
          }
        });
        break;
      default:
        throw new Error('Invalid email type');
    }

    res.json({
      success: true,
      data: result,
      message: `Test ${type} email sent successfully`
    });
  } catch (error: any) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

// Complete end-to-end test
router.post('/test-complete-flow', async (req, res) => {
  try {
    console.log('🚀 Starting complete VAPI voice simulation test...');

    // Step 1: Create test user and simulation
    const testUser = await prisma.user.upsert({
      where: { email: 'e2e-test@vapi-demo.com' },
      update: {},
      create: {
        email: 'e2e-test@vapi-demo.com',
        firstName: 'E2E',
        lastName: 'Test',
        role: 'STUDENT',
        status: 'ACTIVE',
        passwordHash: 'test-password'
      }
    });
    console.log('✅ Step 1: Test user created/found');

    // Step 2: Create simulation
    const simulation = await prisma.voiceSimulation.create({
      data: {
        userId: testUser.id,
        scheduledDate: new Date(Date.now() + 60000), // 1 minute from now
        voicePreference: 'quebec_male_1' as any, // Use proper voice ID
        status: 'SCHEDULED',
        duration: 300
      }
    });
    console.log('✅ Step 2: Voice simulation created');

    // Step 3: Generate JWT token
    const token = JWTService.generateAccessToken({
      userId: testUser.id,
      email: testUser.email,
      role: testUser.role,
      subscriptionTier: testUser.subscriptionTier
    });
    console.log('✅ Step 3: JWT token generated');

    // Step 4: Test VAPI assistant creation
    const questionsData = await vapiService.getProgressiveQuestions();
    const assistant = await vapiService.createFrenchAssistant(
      simulation.voicePreference,
      questionsData
    );
    console.log('✅ Step 4: VAPI assistant created:', assistant.id);

    // Step 5: Test email system
    const { EmailService } = require('@domain/use-cases/emailService');
    const emailResult = await EmailService.sendVoiceSimulationReminderEmail({
      email: testUser.email,
      userName: `${testUser.firstName} ${testUser.lastName}`,
      simulation: {
        id: simulation.id,
        scheduledDate: simulation.scheduledDate,
        voicePreference: simulation.voicePreference
      },
      accessUrl: `http://localhost:3000/voice-simulation/${simulation.id}`,
      timeRemaining: '30 minutes'
    });
    console.log('✅ Step 5: Email system tested');

    // Step 6: Update simulation with assistant info
    await prisma.voiceSimulation.update({
      where: { id: simulation.id },
      data: {
        questionsData: questionsData,
        status: 'SCHEDULED'
      }
    });
    console.log('✅ Step 6: Simulation updated with questions');

    res.json({
      success: true,
      data: {
        user: testUser,
        simulation,
        assistant,
        questions: questionsData,
        token,
        emailResult,
        accessUrl: `http://localhost:3000/voice-simulation/${simulation.id}`,
        testSteps: [
          '✅ User created/found',
          '✅ Voice simulation created',
          '✅ JWT token generated',
          '✅ VAPI assistant created',
          '✅ Email system tested',
          '✅ Simulation updated with questions'
        ]
      },
      message: '🎉 Complete end-to-end test successful!'
    });
  } catch (error: any) {
    console.error('❌ End-to-end test failed:', error);
    res.status(500).json({
      success: false,
      message: error.message,
      error: error.stack
    });
  }
});

// STUDENT ROUTES - Voice Simulation API

// Get available voice options
router.get('/voices', async (req, res) => {
  try {
    // Ensure vapiService is initialized
    if (!vapiService) {
      throw new Error('VAPI service not initialized');
    }

    const voices = vapiService.getVoiceOptions();

    if (!voices || !Array.isArray(voices)) {
      throw new Error('Invalid voice options returned');
    }

    res.json({
      success: true,
      data: voices,
      message: 'Available voices retrieved successfully'
    });
  } catch (error: any) {
    console.error('Error fetching voices:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Failed to fetch available voices',
      error: error.message
    });
  }
});

// Preview voice - Generate audio preview using 11labs API
router.post('/preview', async (req, res) => {
  try {
    const { voiceId, text } = req.body;

    if (!voiceId) {
      return res.status(400).json({
        success: false,
        message: 'Voice ID is required'
      });
    }

    const voice = vapiService.getVoiceById(voiceId);
    if (!voice) {
      return res.status(404).json({
        success: false,
        message: 'Voice not found'
      });
    }

    console.log('🎤 Generating preview for voice:', {
      voiceId: voice.id,
      voiceName: voice.name,
      gender: voice.gender,
      accent: voice.accent,
      elevenlabsVoiceId: voice.voiceId,
      hasCustomText: !!text
    });

    // Preview text - use accent-specific text to showcase differences
    let previewText = text;
    if (!previewText) {
      // Generate accent-specific preview text
      switch (voice.accent) {
        case 'FRANCE':
          previewText = voice.gender === 'MALE'
            ? "Bonjour, je suis Pierre. Je viens de Paris et je serai votre intervieweur aujourd'hui. Écoutez attentivement ma voix française."
            : "Bonjour, je suis Marie. Je viens de France et je serai votre intervieweuse. Ma voix reflète l'élégance du français parisien.";
          break;
        case 'QUEBEC':
          previewText = voice.gender === 'MALE'
            ? "Salut ! Moi c'est Jean-Baptiste, du Québec. J'ai un accent québécois authentique. Écoutez bien ma prononciation distincte."
            : "Bonjour ! Je suis Céline du Québec. Mon accent québécois est chaleureux et unique. Écoutez la différence avec le français de France.";
          break;
        case 'BELGIUM':
          previewText = voice.gender === 'MALE'
            ? "Bonjour, je suis Thomas de Belgique. Mon accent belge est professionnel et distinct. Écoutez les nuances de ma prononciation."
            : "Bonjour, je suis Sophie de Belgique. Mon accent belge est élégant et raffiné. Remarquez les particularités de ma voix.";
          break;
        default:
          previewText = "Bonjour ! Je suis votre assistant vocal. Écoutez cette voix pour vous assurer qu'elle vous convient.";
      }
    }

    // Use 11labs API to generate preview audio
    const elevenLabsApiKey = process.env.ELEVENLABS_API_KEY;
    if (!elevenLabsApiKey) {
      // Try Azure TTS as fallback (uses the same voice IDs already configured)
      const azureKey = process.env.AZURE_SPEECH_KEY;
      const azureRegion = process.env.AZURE_SPEECH_REGION || 'eastus';
      if (azureKey) {
        try {
          const ssml = `<speak version='1.0' xml:lang='fr-FR'><voice name='${voice.voiceId}'>${previewText}</voice></speak>`;
          const azureResponse = await axios.post(
            `https://${azureRegion}.tts.speech.microsoft.com/cognitiveservices/v1`,
            ssml,
            {
              headers: {
                'Ocp-Apim-Subscription-Key': azureKey,
                'Content-Type': 'application/ssml+xml',
                'X-Microsoft-OutputFormat': 'audio-16khz-128kbitrate-mono-mp3'
              },
              responseType: 'arraybuffer',
              timeout: 15000
            }
          );
          const audioBase64 = `data:audio/mpeg;base64,${Buffer.from(azureResponse.data).toString('base64')}`;
          return res.json({
            success: true,
            data: { voiceId: voice.id, previewText, audioBase64, useBrowserTTS: false, gender: voice.gender, accent: voice.accent },
            message: 'Preview audio generated via Azure TTS'
          });
        } catch (azureErr: any) {
          console.warn('Azure TTS preview failed, falling back to browser TTS:', azureErr.message);
        }
      }
      // Final fallback: browser TTS
      return res.json({
        success: true,
        data: {
          voiceId: voice.id,
          previewText,
          audioUrl: null,
          voiceId_11labs: voice.voiceId,
          useBrowserTTS: true,
          gender: voice.gender,
          accent: voice.accent,
          error: 'No TTS provider configured'
        },
        message: 'Preview ready (using browser TTS)'
      });
    }

    try {
      console.log('🎵 Calling 11labs API with voice ID:', voice.voiceId, 'for voice:', voice.name);
      // Call 11labs API to generate audio using the CORRECT 11labs voice ID
      const elevenLabsResponse = await axios.post(
        `https://api.elevenlabs.io/v1/text-to-speech/${voice.voiceId}`,
        {
          text: previewText,
          model_id: 'eleven_multilingual_v2',
          voice_settings: {
            stability: 0.75,
            similarity_boost: 0.75,
            style: 0.0,
            use_speaker_boost: true
          }
        },
        {
          headers: {
            'Accept': 'audio/mpeg',
            'Content-Type': 'application/json',
            'xi-api-key': elevenLabsApiKey
          },
          responseType: 'arraybuffer',
          timeout: 30000 // 30 second timeout
        }
      );

      // Convert audio buffer to base64
      const audioBuffer = Buffer.from(elevenLabsResponse.data);
      const audioBase64 = `data:audio/mpeg;base64,${audioBuffer.toString('base64')}`;

      console.log('✅ Successfully generated audio preview:', {
        voiceId: voice.id,
        voiceName: voice.name,
        gender: voice.gender,
        accent: voice.accent,
        elevenlabsVoiceId: voice.voiceId,
        audioSize: audioBuffer.length,
        audioBase64Length: audioBase64.length
      });

      res.json({
        success: true,
        data: {
          voiceId: voice.id,
          previewText,
          audioBase64: audioBase64,
          voiceId_11labs: voice.voiceId, // This should be DIFFERENT for each voice
          useBrowserTTS: false,
          gender: voice.gender,
          accent: voice.accent
        },
        message: 'Preview audio generated successfully'
      });
    } catch (elevenLabsError: any) {
      console.error('❌ 11labs API error:', {
        status: elevenLabsError.response?.status,
        statusText: elevenLabsError.response?.statusText,
        data: elevenLabsError.response?.data,
        message: elevenLabsError.message,
        voiceId: voice.voiceId,
        voiceName: voice.name
      });

      // Fallback to browser TTS
      res.json({
        success: true,
        data: {
          voiceId: voice.id,
          previewText,
          audioUrl: null,
          voiceId_11labs: voice.voiceId,
          useBrowserTTS: true,
          error: elevenLabsError.response?.data?.detail?.message || elevenLabsError.message
        },
        message: 'Preview ready (using browser TTS as fallback)'
      });
    }
  } catch (error: any) {
    console.error('Error generating voice preview:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Failed to generate voice preview'
    });
  }
});

/**
 * @route POST /api/voice-simulations/start
 * @desc Start a new or resume an existing voice simulation via Vapi
 * @access Private
 */
router.post(
  '/start',
  authenticate,
  async (req: any, res: any, next: any) => {
    try {
      const { type, level, agentDifficulty, voicePreference } = req.body;
      const userId = req.user.id;
      const language = I18nService.getLanguageFromRequest(req);

      const result = await (voiceSimulationService as any).startSimulation({
        userId,
        type,
        level,
        agentDifficulty,
        voicePreference,
        language
      });

      res.json({
        success: true,
        data: result,
        message: 'Simulation started successfully'
      });
    } catch (error: any) {
      const language = I18nService.getLanguageFromRequest(req);
      console.error('❌ Start simulation error:', {
        message: error.message,
        stack: error.stack,
        name: error.name,
        userId: req.user?.id,
        body: req.body
      });

      const errorMessage = error.message && (error.message.includes('voice.') || error.message.includes('error.'))
        ? error.message
        : error.message || 'Simulation start failed';

      res.status(400).json({
        success: false,
        message: errorMessage,
        error: error.message || 'Unknown error'
      });
    }
  }
);

// Book a voice simulation
router.post('/book', authenticate, async (req, res) => {
  try {
    const { bookingType, preferredDates, voicePreference } = req.body;
    const userId = req.user.id;
    const language = I18nService.getLanguageFromRequest(req);

    const result = await voiceSimulationService.bookSimulation({
      userId,
      bookingType,
      preferredDates: preferredDates?.map((date: string) => new Date(date)),
      voicePreference
    }, language);

    res.json({
      success: true,
      data: result,
      message: I18nService.t('success.simulation_booked', language)
    });
  } catch (error: any) {
    const language = I18nService.getLanguageFromRequest(req);
    console.error('❌ Booking error:', {
      message: error.message,
      stack: error.stack,
      name: error.name,
      userId: req.user?.id,
      body: req.body
    });

    const errorMessage = error.message && (error.message.includes('voice.') || error.message.includes('error.'))
      ? error.message
      : I18nService.t('voice.booking_failed', language);

    res.status(400).json({
      success: false,
      message: errorMessage,
      error: error.message || 'Unknown error'
    });
  }
});

// Delete a CANCELLED voice simulation (permanent deletion)
router.delete('/delete/:id', authenticate, async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user?.userId || req.user?.id;
    const language = I18nService.getLanguageFromRequest(req);

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: 'User ID not found in token'
      });
    }

    // Only allow deletion of CANCELLED sessions
    const simulation = await prisma.voiceSimulation.findFirst({
      where: {
        id,
        userId,
        status: 'CANCELLED'
      }
    });

    if (!simulation) {
      return res.status(404).json({
        success: false,
        message: language === 'fr'
          ? 'Simulation annulée introuvable'
          : 'Cancelled simulation not found'
      });
    }

    // Delete the simulation permanently
    await prisma.voiceSimulation.delete({
      where: { id }
    });

    res.json({
      success: true,
      message: language === 'fr'
        ? 'Simulation supprimée avec succès'
        : 'Simulation deleted successfully'
    });
  } catch (error: any) {
    const language = I18nService.getLanguageFromRequest(req);
    res.status(400).json({
      success: false,
      message: error.message || (language === 'fr' ? 'Erreur lors de la suppression' : 'Error deleting simulation')
    });
  }
});

// Cancel a voice simulation booking
router.delete('/cancel/:id', authenticate, async (req, res) => {
  try {
    const { id } = req.params;
    // Check both id and userId for compatibility - prioritize userId from JWT
    const userId = req.user?.userId || req.user?.id;
    const language = I18nService.getLanguageFromRequest(req);

    if (!userId) {
      console.error('❌ No userId found in token:', {
        user: req.user,
        hasId: !!req.user?.id,
        hasUserId: !!req.user?.userId
      });
      return res.status(401).json({
        success: false,
        message: 'User ID not found in token'
      });
    }

    console.log('🗑️ Cancel endpoint called:', {
      simulationId: id,
      userId,
      userObject: req.user,
      userIdType: typeof userId,
      idType: typeof id,
      hasUserId: !!req.user?.userId,
      hasId: !!req.user?.id,
      userIdFromToken: req.user?.userId,
      idFromToken: req.user?.id
    });

    const result = await voiceSimulationService.cancelSimulation(id, userId, language);

    res.json({
      success: true,
      data: result,
      message: language === 'fr'
        ? 'Simulation annulée avec succès'
        : 'Simulation cancelled successfully'
    });
  } catch (error: any) {
    const language = I18nService.getLanguageFromRequest(req);
    res.status(400).json({
      success: false,
      message: error.message
    });
  }
});

// Reschedule a voice simulation booking
router.put('/reschedule/:id', authenticate, async (req, res) => {
  try {
    const { id } = req.params;
    const { newDate, voicePreference } = req.body;
    // Check both id and userId for compatibility - prioritize userId from JWT
    const userId = req.user?.userId || req.user?.id;
    const language = I18nService.getLanguageFromRequest(req);

    if (!userId) {
      console.error('❌ No userId found in token (reschedule):', {
        user: req.user,
        hasId: !!req.user?.id,
        hasUserId: !!req.user?.userId
      });
      return res.status(401).json({
        success: false,
        message: 'User ID not found in token'
      });
    }

    console.log('📅 Reschedule endpoint called:', {
      simulationId: id,
      userId,
      userObject: req.user,
      newDate,
      voicePreference,
      userIdType: typeof userId,
      idType: typeof id,
      hasUserId: !!req.user?.userId,
      hasId: !!req.user?.id,
      userIdFromToken: req.user?.userId,
      idFromToken: req.user?.id
    });

    if (!newDate) {
      return res.status(400).json({
        success: false,
        message: language === 'fr'
          ? 'Nouvelle date requise'
          : 'New date required'
      });
    }

    const result = await voiceSimulationService.rescheduleSimulation(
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
        ? 'Simulation reprogrammée avec succès'
        : 'Simulation rescheduled successfully'
    });
  } catch (error: any) {
    const language = I18nService.getLanguageFromRequest(req);
    res.status(400).json({
      success: false,
      message: error.message
    });
  }
});

// Access voice simulation via temporary token (for email links)
router.get('/access/:simulationId', temporaryOrRegularAuth('voice'), async (req, res) => {
  try {
    const { simulationId } = req.params;
    const userId = req.user.id;

    const result = await voiceSimulationService.getSimulation(simulationId, userId);

    res.json({
      success: true,
      data: result,
      message: 'Voice simulation accessed successfully via temporary token'
    });
  } catch (error: any) {
    res.status(404).json({
      success: false,
      message: error.message
    });
  }
});

// Get user's simulation history
router.get('/history', authenticate, async (req, res) => {
  try {
    // Check both id and userId for compatibility - prioritize userId from JWT
    const userId = req.user?.userId || req.user?.id;

    if (!userId) {
      console.error('❌ No userId found in token (history):', {
        user: req.user,
        hasId: !!req.user?.id,
        hasUserId: !!req.user?.userId
      });
      return res.status(401).json({
        success: false,
        message: 'User ID not found in token'
      });
    }

    // OPTIMIZATION: Check cache first
    const { cacheService } = await import('@domain/use-cases/CacheService');
    const cacheKey = `voice-simulations:${userId}`;
    const cached = cacheService.get<any>(cacheKey);

    if (cached) {
      console.log('✅ Returning cached simulation history for user:', userId);
      return res.json({
        success: true,
        data: cached,
        cached: true
      });
    }

    console.log('📋 Fetching simulation history for user:', userId);
    const result = await voiceSimulationService.getUserSimulations(userId);

    console.log('📋 User simulations result:', {
      simulationsCount: result.simulations?.length || 0,
      bookingsCount: result.bookings?.length || 0
    });

    const validSimulations = filterValidSimulations(result.simulations || []);

    // Check and update EXPIRED status based on scheduledDate
    const now = new Date();

    // OPTIMIZATION: Use updateMany instead of iterating through all results
    // Mark SCHEDULED sessions as EXPIRED if scheduledDate has passed
    await prisma.voiceSimulation.updateMany({
      where: {
        userId,
        status: 'SCHEDULED',
        scheduledDate: { lt: now }
      },
      data: { status: 'EXPIRED' }
    });

    // Mark EXPIRED sessions as SCHEDULED if scheduledDate is in the future (correction)
    await prisma.voiceSimulation.updateMany({
      where: {
        userId,
        status: 'EXPIRED',
        scheduledDate: { gte: now }
      },
      data: { status: 'SCHEDULED' }
    });

    // Re-fetch to get updated statuses (much faster than iterating and updating one by one)
    // Since we just updated the DB, we can just return the simulations with the correct status
    // But since we already fetched them above (before update), we might have stale status in memory.
    // However, for the list view, exact real-time status update for *just expired* items isn't critical enough 
    // to warrant a double fetch. We can just manually update the status in the memory array for display.

    const processedSimulations = validSimulations.map((sim: any) => {
      const scheduledDate = sim.scheduledDate ? new Date(sim.scheduledDate) : null;

      if (sim.status === 'SCHEDULED' && scheduledDate && scheduledDate < now) {
        return { ...sim, status: 'EXPIRED' };
      }
      if (sim.status === 'EXPIRED' && scheduledDate && scheduledDate >= now) {
        return { ...sim, status: 'SCHEDULED' };
      }
      return sim;
    });

    // Ensure scheduledDate is serialized as ISO string for JSON
    const serializedSimulations = processedSimulations.map((sim: any) => ({
      ...sim,
      scheduledDate: sim.scheduledDate instanceof Date
        ? sim.scheduledDate.toISOString()
        : sim.scheduledDate,
      createdAt: sim.createdAt instanceof Date
        ? sim.createdAt.toISOString()
        : sim.createdAt,
      updatedAt: sim.updatedAt instanceof Date
        ? sim.updatedAt.toISOString()
        : sim.updatedAt
    }));

    console.log('✅ Returning valid simulations:', {
      total: serializedSimulations.length,
      simulations: serializedSimulations.map((s: any) => ({
        id: s.id,
        scheduledDate: s.scheduledDate,
        scheduledDateType: typeof s.scheduledDate,
        status: s.status
      }))
    });

    // OPTIMIZATION: Cache results for 2 minutes
    cacheService.set(cacheKey, serializedSimulations, 2 * 60 * 1000);

    res.json({
      success: true,
      data: serializedSimulations
    });
  } catch (error: any) {
    console.error('❌ Error fetching simulation history:', error);
    console.error('Error details:', {
      message: error.message,
      stack: error.stack,
      name: error.name
    });
    res.status(500).json({
      success: false,
      message: error.message || 'Failed to fetch simulation history',
      error: error.message || 'Unknown error'
    });
  }
});

// Consolidated dashboard overview (history + usage + access + stats)
router.get('/dashboard/overview', authenticate, async (req, res) => {
  try {
    const userId = req.user?.userId || req.user?.id;
    if (!userId) {
      return res.status(401).json({
        success: false,
        message: 'User ID not found in token'
      });
    }

    const { cacheService } = await import('@domain/use-cases/CacheService');
    const cacheKey = `voice-dashboard:${userId}`;
    const cached = cacheService.get<any>(cacheKey);
    if (cached) {
      return res.json({
        success: true,
        data: cached,
        cached: true
      });
    }

    const [simulationResult, limitInfo, activeSubscription, platformStats] = await Promise.all([
      voiceSimulationService.getUserSimulations(userId),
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
      getPlatformStats()
    ]);

    const validSimulations = filterValidSimulations(simulationResult.simulations || []);
    const subscriptionTier = activeSubscription?.tier || limitInfo.subscriptionTier;
    const hasPaidAccess = ['PREMIUM', 'PRO'].includes(subscriptionTier);
    const remainingFreeAttempts = limitInfo.subscriptionTier === 'FREE' ? limitInfo.remaining : 0;
    const accessGranted = hasPaidAccess || remainingFreeAttempts > 0;

    const now = new Date();
    const daysRemaining = Math.max(
      0,
      Math.ceil((limitInfo.periodEndDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24))
    );

    const overview = {
      simulations: validSimulations,
      bookings: simulationResult.bookings || [],
      usage: {
        monthlyCount: simulationResult.monthlyCount || 0,
        periodStartDate: limitInfo.periodStartDate.toISOString(),
        periodEndDate: limitInfo.periodEndDate.toISOString(),
        daysRemaining
      },
      access: {
        subscriptionTier,
        accessGranted,
        hasPaidAccess,
        remainingFreeAttempts,
        limitInfo: {
          canCreate: limitInfo.canCreate,
          remaining: limitInfo.remaining,
          maxSimulations: limitInfo.maxSimulations,
          totalSimulationsUsed: limitInfo.totalSimulationsUsed
        }
      },
      subscription: activeSubscription
        ? {
          id: activeSubscription.id,
          tier: activeSubscription.tier,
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
    console.error('❌ Error building voice simulation dashboard:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Failed to load voice simulation dashboard'
    });
  }
});

// Get user's monthly voice simulation count (OPTIMIZED: caching)
router.get('/monthly-count', authenticate, async (req, res) => {
  try {
    const userId = req.user.id;

    // OPTIMIZATION: Check cache first
    const { cacheService } = await import('@domain/use-cases/CacheService');
    const cacheKey = `voice-monthly-count:${userId}`;
    const cached = cacheService.get<any>(cacheKey);

    if (cached) {
      console.log('✅ Returning cached monthly count for user:', userId);
      return res.json({
        success: true,
        data: cached,
        cached: true
      });
    }
    const language = I18nService.getLanguageFromRequest(req);

    // Get current month's simulation count
    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const endOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);

    // Count only valid sessions (sessions with AIFeedback)
    // PRO/PREMIUM users: Maximum 2 feedbacks (2 valid sessions)
    // Only count COMPLETED sessions with AI feedback - these are the only valid ones
    const monthlyCount = await prisma.voiceSimulation.count({
      where: {
        userId: userId,
        createdAt: {
          gte: startOfMonth,
          lte: endOfMonth
        },
        status: 'COMPLETED', // Only count completed simulations
        aiFeedbacks: {
          some: {} // Must have at least one AIFeedback to be valid
        }
      }
    });

    // Get user's subscription tier to determine limit
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { subscriptionTier: true }
    });

    // Voice simulation limits based on subscription tier
    // PRO/PREMIUM users: Maximum 2 feedbacks (2 valid sessions)
    let limit = 0;
    if (user?.subscriptionTier === 'PREMIUM' || user?.subscriptionTier === 'PRO') {
      limit = 2; // 2 valid sessions (with feedback) per month for Premium/Pro
    } else {
      limit = 0; // Free users cannot access voice simulations
    }

    const remaining = Math.max(0, limit - monthlyCount);

    const responseData = {
      monthlyCount,
      limit,
      remaining,
      subscriptionTier: user?.subscriptionTier || 'FREE'
    };

    // OPTIMIZATION: Cache monthly count for 1 minute
    cacheService.set(cacheKey, responseData, 60 * 1000);

    res.json({
      success: true,
      data: responseData
    });
  } catch (error: any) {
    console.error('Error getting monthly count:', error);
    const language = I18nService.getLanguageFromRequest(req);
    res.status(500).json({
      success: false,
      message: language === 'fr'
        ? 'Erreur lors de la récupération du compte mensuel'
        : 'Failed to get monthly count'
    });
  }
});

// ADMIN ROUTES - Mark expired sessions (for manual trigger)
router.post('/admin/mark-expired', requireRole(['ADMIN', 'SENIOR_MANAGER']), async (req, res) => {
  try {
    const result = await voiceSimulationService.markExpiredSessions();
    res.json({
      success: true,
      message: `Marked ${result.scheduled + result.active} expired session(s)`,
      data: result
    });
  } catch (error: any) {
    console.error('Error marking expired sessions:', error);
    res.status(500).json({
      success: false,
      message: error.message || 'Failed to mark expired sessions'
    });
  }
});

// MANAGER ROUTES

// Upload PDF question bank
router.post('/question-bank/upload',
  authenticate,
  requireRole(['SENIOR_MANAGER', 'ADMIN']),
  upload.single('pdf'),
  async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({
          success: false,
          message: 'PDF file is required'
        });
      }

      const { title, description, level, category } = req.body;
      const managerId = req.user.id;

      const result = await questionBankService.uploadPDF({
        managerId,
        title,
        description,
        level,
        category,
        filePath: req.file.path
      });

      res.json({
        success: true,
        data: result
      });
    } catch (error: any) {
      res.status(400).json({
        success: false,
        message: error.message
      });
    }
  }
);

// Get manager's question banks
router.get('/question-bank/my-banks',
  authenticate,
  requireRole(['SENIOR_MANAGER', 'ADMIN']),
  async (req, res) => {
    try {
      const managerId = req.user.id;

      const result = await questionBankService.getManagerQuestionBanks(managerId);

      res.json({
        success: true,
        data: result
      });
    } catch (error: any) {
      res.status(500).json({
        success: false,
        message: error.message
      });
    }
  }
);

// ADMIN ROUTES

// Create a new question bank directly (from JSON/manual input)
router.post('/question-bank',
  authenticate,
  requireRole(['SENIOR_MANAGER', 'ADMIN']),
  async (req, res) => {
    try {
      const { title, description, level, category, extractedQuestions, isActive } = req.body;
      const managerId = req.user.id;

      if (!title || !extractedQuestions || extractedQuestions.length === 0) {
        return res.status(400).json({
          success: false,
          message: 'Title and extractedQuestions are required'
        });
      }

      // Create question bank record
      const questionBank = await prisma.questionBank.create({
        data: {
          managerId,
          title,
          description,
          extractedQuestions,
          level: level as any,
          category: category as any,
          isActive: isActive !== undefined ? isActive : true
        }
      });

      res.json({
        success: true,
        data: questionBank
      });
    } catch (error: any) {
      console.error('Error creating question bank:', error);
      res.status(500).json({
        success: false,
        message: error.message || 'Internal server error while creating question bank'
      });
    }
  }
);

// Get all question banks
router.get('/question-bank/all',
  authenticate,
  requireRole(['ADMIN']),
  async (req, res) => {
    try {
      const result = await questionBankService.getAllQuestionBanks();

      res.json({
        success: true,
        data: result
      });
    } catch (error: any) {
      res.status(500).json({
        success: false,
        message: error.message
      });
    }
  }
);

// Update question bank status
router.patch('/question-bank/:questionBankId/status',
  authenticate,
  requireRole(['SENIOR_MANAGER', 'ADMIN']),
  async (req, res) => {
    try {
      const { questionBankId } = req.params;
      const { isActive } = req.body;
      const userId = req.user.id;

      const result = await questionBankService.updateQuestionBankStatus(
        questionBankId,
        isActive,
        userId
      );

      res.json({
        success: true,
        data: result
      });
    } catch (error: any) {
      res.status(400).json({
        success: false,
        message: error.message
      });
    }
  }
);

// Get question bank statistics
router.get('/question-bank/stats',
  authenticate,
  requireRole(['ADMIN']),
  async (req, res) => {
    try {
      const result = await questionBankService.getQuestionBankStats();

      res.json({
        success: true,
        data: result
      });
    } catch (error: any) {
      res.status(500).json({
        success: false,
        message: error.message
      });
    }
  }
);

// VAPI WEBHOOK ENDPOINTS

// Handle VAPI call status updates
// PRISMA PERSISTENCE FIX: Update Prisma call records (like working simulator)
router.post('/webhook/vapi/status', async (req, res) => {
  try {
    const event = req.body;
    const { message } = event;
    const { call, status } = message || {};
    const callId = call?.id || req.body.callId;

    if (!callId) {
      return res.status(200).json({ success: true, message: 'Missing callId (non-fatal)' });
    }

    console.log(`📊 VAPI Status Update for ${callId}: ${status}`);

    // Update Prisma call record (like working simulator)
    const updateData: any = {
      status: status || 'unknown',
      updatedAt: new Date()
    };

    if (call?.startedAt) {
      updateData.startedAt = new Date(call.startedAt);
    }
    if (call?.endedAt) {
      updateData.endedAt = new Date(call.endedAt);
    }
    if (call?.endedReason) {
      updateData.endedReason = call.endedReason;
    }

    try {
      const updateResult = await prisma.vapiCall.updateMany({
        where: { callId: callId },
        data: updateData
      });
      console.log(`✅ Prisma VapiCall updated: ${updateResult.count} record(s) for ${callId}`);
    } catch (prismaError: any) {
      console.error(`❌ FAILED to update Prisma VapiCall:`, prismaError.message);
      console.error(`❌ Prisma error code:`, prismaError.code);
      // Don't throw - webhooks should always return 200
    }

    res.status(200).json({ success: true });
  } catch (error: any) {
    console.error('Error handling VAPI status webhook:', error);
    // Always return 200 to prevent Vapi from retrying
    res.status(200).json({ success: true, error: error.message });
  }
});

// Handle VAPI call transcripts
// PRISMA PERSISTENCE FIX: Store transcripts in Prisma (like working simulator)
router.post('/webhook/vapi/transcript', async (req, res) => {
  try {
    const event = req.body;
    const { message } = event;
    const { call, transcript, role, timestamp } = message || {};
    const callId = call?.id || req.body.callId;

    if (!callId || !transcript) {
      return res.status(200).json({ success: true, message: 'Missing callId or transcript (non-fatal)' });
    }

    console.log(`💬 VAPI Transcript from ${role || 'unknown'}: ${transcript.substring(0, 50)}...`);

    // Store transcript in Prisma (like working simulator)
    await prisma.vapiTranscript.create({
      data: {
        callId: callId,
        transcript,
        language: role || 'user',
        confidence: 1.0
      }
    });

    // Also update call record with full transcript if available
    if (message?.transcript) {
      await prisma.vapiCall.updateMany({
        where: { callId: callId },
        data: { transcriptUrl: message.transcript }
      });
    }

    res.status(200).json({ success: true });
  } catch (error: any) {
    console.error('Error handling VAPI transcript webhook:', error);
    // Always return 200 to prevent Vapi from retrying
    res.status(200).json({ success: true, error: error.message });
  }
});

// Handle VAPI end-of-call-report (includes analysis)
// PRISMA PERSISTENCE FIX: Update Prisma with final call data and cleanup (like working simulator)
router.post('/webhook/vapi/analysis', async (req, res) => {
  try {
    const event = req.body;
    const { message } = event;
    const { call, endedReason, transcript, messages, analysis } = message || {};
    const callId = call?.id || req.body.callId;

    if (!callId) {
      return res.status(200).json({ success: true, message: 'Missing callId (non-fatal)' });
    }

    console.log(`📋 VAPI End-of-call report for ${callId}`);

    // Update call with final data (like working simulator)
    const updateData: any = {
      status: 'ended',
      endedAt: new Date(),
      updatedAt: new Date()
    };

    if (endedReason) updateData.endedReason = endedReason;
    if (transcript) updateData.transcriptUrl = transcript;
    if (analysis) {
      updateData.metadata = typeof analysis === 'string' ? JSON.parse(analysis) : analysis;
    }

    await prisma.vapiCall.updateMany({
      where: { callId: callId },
      data: updateData
    });

    // Clean up active session (like working simulator)
    await prisma.vapiActiveSession.deleteMany({
      where: { callId: callId }
    });

    console.log(`✅ Call ${callId} finalized and session cleaned up`);

    res.status(200).json({ success: true });
  } catch (error: any) {
    console.error('Error handling VAPI end-of-call webhook:', error);
    // Always return 200 to prevent Vapi from retrying
    res.status(200).json({ success: true, error: error.message });
  }
});

// VAPI Function Call Handler - Handles all function calls from VAPI during conversation
router.post('/vapi-function-call', async (req, res) => {
  try {
    // Verify VAPI secret if needed
    const serverUrlSecret = req.headers['x-vapi-secret'] || req.headers.authorization;
    const expectedSecret = process.env.VAPI_SERVER_URL_SECRET || 'vapi-secret-key';

    if (serverUrlSecret && serverUrlSecret !== expectedSecret) {
      return res.status(401).json({
        success: false,
        error: 'Unauthorized'
      });
    }

    // VAPI sends function calls in different formats - handle both
    let functionName: string;
    let parameters: any;
    let call: any;
    let callId: string | undefined;
    let assistantId: string | undefined;

    // Format 1: Direct function call format
    if (req.body.function_call || req.body.name) {
      functionName = req.body.function_call?.name || req.body.name;
      parameters = req.body.function_call?.arguments ? JSON.parse(req.body.function_call.arguments) : req.body.arguments || req.body.parameters || {};
      call = req.body.call || {};
      callId = call.id || req.body.callId;
      assistantId = call.assistantId || req.body.assistantId;
    }
    // Format 2: Message format (VAPI standard)
    else if (req.body.message) {
      const message = req.body.message;
      if (message.function_call) {
        functionName = message.function_call.name;
        parameters = message.function_call.arguments ? JSON.parse(message.function_call.arguments) : {};
      } else {
        functionName = req.body.functionName || req.body.name;
        parameters = req.body.parameters || req.body.arguments || {};
      }
      call = req.body.call || message.call || {};
      callId = call.id || message.callId || req.body.callId;
      assistantId = call.assistantId || message.assistantId || req.body.assistantId;
    }
    // Format 3: Simplified format
    else {
      functionName = req.body.functionName || req.body.name || req.body.function;
      parameters = req.body.parameters || req.body.arguments || {};
      call = req.body.call || {};
      callId = call.id || req.body.callId;
      assistantId = call.assistantId || req.body.assistantId;
    }

    if (!functionName) {
      console.error('❌ No function name provided in request:', req.body);
      return res.status(400).json({
        success: false,
        error: 'Function name is required'
      });
    }

    console.log(`📞 VAPI Function Call: ${functionName}`, {
      parameters,
      callId,
      assistantId,
      requestFormat: req.body.function_call ? 'function_call' : req.body.message ? 'message' : 'direct'
    });

    // Extract simulationType from request or determine from context
    let simulationType = req.body.simulationType || req.body.simulation_type || 'voice';

    // Find simulation by callId or assistantId - check both voice and immigration
    let simulation = null;
    let isImmigration = false;

    if (callId) {
      // Try voice simulation first
      simulation = await prisma.voiceSimulation.findFirst({
        where: {
          OR: [
            { vapiSessionId: callId },
            { vapiSessionId: { contains: callId } }
          ]
        }
      });

      // If not found, try immigration simulation
      if (!simulation) {
        // Note: ImmigrationSimulation doesn't have vapiSessionId field
        // Search by other fields if needed, or skip this check for immigration
        const immigrationSim = await prisma.immigrationSimulation.findFirst({
          where: {
            id: callId // Fallback: try ID match
          }
        });
        if (immigrationSim) {
          simulation = immigrationSim as any;
          isImmigration = true;
          simulationType = 'immigration';
        }
      }
    }

    if (!simulation && assistantId) {
      // Try to find by assistant ID pattern - check both tables
      const voiceSims = await prisma.voiceSimulation.findMany({
        where: { status: 'ACTIVE' },
        orderBy: { createdAt: 'desc' },
        take: 1
      });
      if (voiceSims.length > 0) {
        simulation = voiceSims[0];
      } else {
        const immigrationSims = await prisma.immigrationSimulation.findMany({
          where: { status: 'ACTIVE' },
          orderBy: { createdAt: 'desc' },
          take: 1
        });
        if (immigrationSims.length > 0) {
          simulation = immigrationSims[0] as any;
          isImmigration = true;
          simulationType = 'immigration';
        }
      }
    }

    if (!simulation) {
      console.error('❌ Simulation not found for function call:', { callId, assistantId, simulationType });
      return res.status(404).json({
        success: false,
        error: 'Simulation not found'
      });
    }

    // Get active session - handle both voice and immigration
    let session = null;
    if (isImmigration || simulationType === 'immigration') {
      // For immigration, get active session from ImmigrationSimulationService
      const ImmigrationSimulationService = require('@domain/use-cases/immigrationSimulationService');
      session = ImmigrationSimulationService.getActiveSession(simulation.id);

      // If session doesn't exist, try to create it from database
      if (!session) {
        const immigrationSim = await prisma.immigrationSimulation.findUnique({
          where: { id: simulation.id }
        });
        if (immigrationSim && immigrationSim.status === 'ACTIVE') {
          // Recreate session from database if it was lost
          const responses = JSON.parse((immigrationSim as any).responses || '{}');
          const sessionPreferences = ImmigrationSimulationService.extractSessionPreferences(immigrationSim);
          const needsTopicDiscovery = !sessionPreferences?.normalizedTopic;
          session = {
            simulationId: simulation.id,
            userId: immigrationSim.userId,
            country: immigrationSim.country,
            immigrationType: immigrationSim.immigrationType,
            topic: sessionPreferences.normalizedTopic || sessionPreferences.topic || immigrationSim.immigrationType,
            askedQuestions: new Map(Object.keys(responses).map(qId => [qId, responses[qId]])),
            questionResponses: new Map(Object.keys(responses).map(qId => [qId, responses[qId]])),
            currentLevel: immigrationSim.level || 'B1',
            questionCount: Object.keys(responses).length,
            performanceScores: {
              relevance: [],
              completeness: [],
              clarity: [],
              language: [],
              credibility: []
            },
            preferences: sessionPreferences,
            startTime: immigrationSim.startedAt || immigrationSim.createdAt,
            needsTopicDiscovery,
            topicDiscoveryCompleted: !needsTopicDiscovery,
            topicCaptureAsked: false
          };
          // Store it back in the active sessions
          const activeImmigrationSessions = (ImmigrationSimulationService as any).activeImmigrationSessions;
          if (activeImmigrationSessions) {
            activeImmigrationSessions.set(simulation.id, session);
          }
        }
      }
    } else {
      session = voiceSimulationService.getActiveSession(simulation.id);
    }

    if (!session) {
      console.error('❌ Active session not found for simulation:', {
        simulationId: simulation.id,
        simulationType,
        isImmigration,
        status: (simulation as any).status
      });
      return res.status(404).json({
        success: false,
        error: 'Active session not found'
      });
    }

    // Handle different function calls
    let result: any = {};

    if (simulationType === 'immigration') {
      // Immigration simulation function calls
      const ImmigrationSimulationService = require('@domain/use-cases/immigrationSimulationService');

      switch (functionName) {
        case 'fetch_next_question': {
          // Fetch immigration questions from question bank - TRACK QUESTIONS TO AVOID REPETITION
          const immigrationSim = isImmigration
            ? simulation
            : await prisma.immigrationSimulation.findUnique({
              where: { id: simulation.id },
              select: { country: true, immigrationType: true, level: true }
            });

          if (!immigrationSim) {
            throw new Error('Immigration simulation not found');
          }
          const immigrationType = (immigrationSim as any).immigrationType || parameters.topic || 'immigration';
          const sessionPreferences = session?.preferences || ImmigrationSimulationService.extractSessionPreferences(immigrationSim);
          const needsTopicCapture = (session as any)?.needsTopicDiscovery && !(session as any)?.topicDiscoveryCompleted;

          if (needsTopicCapture) {
            const captureQuestionId = TOPIC_CAPTURE_QUESTION_ID;
            if (session?.askedQuestions && !session.askedQuestions.has(captureQuestionId)) {
              session.askedQuestions.set(captureQuestionId, {
                question: TOPIC_CAPTURE_QUESTION_TEXT,
                level: 'A2',
                category: 'PERSONAL',
                timestamp: new Date()
              });
            }
            session.topicCaptureAsked = true;
            result = {
              question: TOPIC_CAPTURE_QUESTION_TEXT,
              questionId: captureQuestionId,
              level: 'A2',
              category: 'PERSONAL',
              availableCount: 1
            };
            break;
          }
          const determineTimelineWindow = (seconds: number) => {
            if (seconds < 120) {
              return {
                phase: 'INTRO',
                allowedLevels: ['A1', 'A2'],
                fallbackLevel: 'A1',
                preferredCategories: ['PERSONAL', 'PERSONAL_INFO', 'GENERAL', 'FAMILY']
              };
            }
            if (seconds < 240) {
              return {
                phase: 'PROJECT',
                allowedLevels: ['B1', 'B2'],
                fallbackLevel: 'B1',
                preferredCategories: ['IMMIGRATION', 'WORK', 'MOTIVATION']
              };
            }
            return {
              phase: 'ADVANCED',
              allowedLevels: ['B2', 'C1', 'C2'],
              fallbackLevel: 'B2',
              preferredCategories: ['IMMIGRATION', 'LEGAL', 'CREDIBILITY']
            };
          };

          const sessionStartRaw = session?.startTime || (simulation as any).startedAt || new Date();
          const sessionStart = sessionStartRaw instanceof Date ? sessionStartRaw : new Date(sessionStartRaw);
          const elapsedSeconds = Math.max(0, Math.floor((Date.now() - sessionStart.getTime()) / 1000));
          const normalizedRequestedLevel = (parameters.level || session?.currentLevel || (immigrationSim as any).level || 'B1').toUpperCase();
          const timelineWindow = determineTimelineWindow(elapsedSeconds);
          let levelToUse = timelineWindow.allowedLevels.includes(normalizedRequestedLevel)
            ? normalizedRequestedLevel
            : timelineWindow.fallbackLevel;

          if (levelToUse !== normalizedRequestedLevel) {
            console.log('ℹ️ Immigration timeline enforcement overriding requested level', {
              requested: normalizedRequestedLevel,
              enforced: levelToUse,
              phase: timelineWindow.phase,
              elapsedSeconds
            });
          }

          const requestedCategory = (parameters.category || '').toString().toUpperCase();
          const topicMap: { [key: string]: string } = {
            'school': 'student',
            'work': 'work',
            'relocation': 'family',
            'family': 'family',
            'immigration': 'immigration',
            'general': 'immigration',
            'student': 'student',
            'skilled_worker': 'work',
            'work_permit': 'work',
            'family_reunification': 'family'
          };

          const sessionTopic = sessionPreferences?.normalizedTopic || sessionPreferences?.topic;
          const normalizedTopic = topicMap[sessionTopic || ''] || topicMap[immigrationType] || sessionTopic || immigrationType;

          const topicCategoryMap: { [key: string]: string[] } = {
            'student': ['IMMIGRATION', 'SCHOOL', 'EDUCATION', 'GENERAL'],
            'work': ['WORK', 'IMMIGRATION', 'CAREER'],
            'family': ['IMMIGRATION', 'FAMILY', 'CREDIBILITY'],
            'immigration': ['IMMIGRATION', 'GENERAL']
          };

          const topicCategories = topicCategoryMap[normalizedTopic] || [];
          const allowedCategories = Array.from(
            new Set([requestedCategory, ...topicCategories, ...timelineWindow.preferredCategories].filter(Boolean))
          ).map(cat => cat.toUpperCase());

          const topicKeywords: { [key: string]: string[] } = {
            'student': ['école', 'études', 'étudiant', 'université', 'éducation', 'permis d\'études'],
            'skilled_worker': ['travailleur', 'qualifié', 'profession', 'emploi', 'compétences'],
            'work': ['travail', 'emploi', 'profession', 'carrière', 'permis'],
            'work_permit': ['travail', 'emploi', 'profession', 'carrière', 'permis de travail'],
            'family_reunification': ['famille', 'déménagement', 'réunification', 'regroupement', 'parrainage'],
            'family': ['famille', 'déménagement', 'réunification', 'regroupement', 'parrainage']
          };

          const filterByCategoryAndTopic = (questionList: any[]) => {
            let list = questionList.filter((q: any) => {
              const qCategory = (q.category || 'IMMIGRATION').toString().toUpperCase();
              return allowedCategories.length === 0 || allowedCategories.includes(qCategory);
            });

            const keywordTopic = topicKeywords[normalizedTopic] ? normalizedTopic : (topicMap[normalizedTopic] || normalizedTopic);
            if (keywordTopic && topicKeywords[keywordTopic]) {
              list = list.filter((q: any) => {
                const qText = (q.text || q.question || '').toLowerCase();
                const keywords = topicKeywords[keywordTopic] || [];
                return keywords.length === 0 || keywords.some(keyword => qText.includes(keyword));
              });
            }
            return list;
          };

          let questions = await vapiService.getRandomQuestions(levelToUse, 30);
          let filteredQuestions = filterByCategoryAndTopic(questions);

          if (filteredQuestions.length === 0) {
            for (const fallbackLevel of timelineWindow.allowedLevels) {
              const fallbackList = await vapiService.getRandomQuestions(fallbackLevel, 30);
              const filtered = filterByCategoryAndTopic(fallbackList);
              if (filtered.length > 0) {
                filteredQuestions = filtered;
                levelToUse = fallbackLevel;
                break;
              }
            }
          }

          if (filteredQuestions.length === 0) {
            const genericList = await vapiService.getRandomQuestions('B1', 40);
            filteredQuestions = filterByCategoryAndTopic(genericList);
          }

          // EXCLUDE ALREADY ASKED QUESTIONS - CRITICAL FOR MEMORY
          const askedIds = session?.askedQuestions ? Array.from(session.askedQuestions.keys()) : [];
          const excludeIds = parameters.excludeQuestionIds || [];
          const allExcludedIds = [...askedIds, ...excludeIds];

          const availableQuestions = filteredQuestions.filter((q: any) => {
            const qId = q.id || q.questionId || JSON.stringify(q);
            return !allExcludedIds.includes(qId);
          });

          // If no questions available, try other levels or categories
          if (availableQuestions.length === 0) {
            console.warn('⚠️ No questions available at current level/category, trying fallback');
            if (questions.length === 0) {
              questions = await vapiService.getRandomQuestions('B1', 30);
            }
            const fallbackQuestions = filterByCategoryAndTopic(questions).filter((q: any) => {
              const qId = q.id || q.questionId || JSON.stringify(q);
              return !allExcludedIds.includes(qId);
            });

            if (fallbackQuestions.length > 0) {
              const selectedQuestion = fallbackQuestions[Math.floor(Math.random() * fallbackQuestions.length)];
              const questionId = selectedQuestion.id || selectedQuestion.questionId || `immigration_${Date.now()}`;

              // Mark as asked in session
              if (session && session.askedQuestions) {
                session.askedQuestions.set(questionId, {
                  question: selectedQuestion.text || selectedQuestion.question,
                  level: selectedQuestion.level || levelToUse,
                  category: selectedQuestion.category || allowedCategories[0] || 'IMMIGRATION',
                  timestamp: new Date()
                });
                session.questionCount = (session.questionCount || 0) + 1;
                session.currentLevel = (selectedQuestion.level || levelToUse || session.currentLevel || 'B1').toString().toUpperCase();
              }

              result = {
                question: selectedQuestion.text || selectedQuestion.question || selectedQuestion.questionText,
                questionId: questionId,
                level: selectedQuestion.level || levelToUse,
                category: selectedQuestion.category || allowedCategories[0] || 'IMMIGRATION',
                availableCount: fallbackQuestions.length
              };
            } else {
              // Last resort: return a default question
              result = {
                question: `Parlez-moi de votre projet d'immigration au ${(immigrationSim as any).country || 'Canada'}.`,
                questionId: `immigration_fallback_${Date.now()}`,
                level: levelToUse,
                category: allowedCategories[0] || 'IMMIGRATION',
                availableCount: 0
              };
            }
          } else {
            // Select random question from available ones
            const selectedQuestion = availableQuestions[Math.floor(Math.random() * availableQuestions.length)];
            const questionId = selectedQuestion.id || selectedQuestion.questionId || `immigration_${Date.now()}`;

            // CRITICAL: Mark as asked in session to avoid repetition
            if (session && session.askedQuestions) {
              session.askedQuestions.set(questionId, {
                question: selectedQuestion.text || selectedQuestion.question,
                level: selectedQuestion.level || levelToUse,
                category: selectedQuestion.category || allowedCategories[0] || 'IMMIGRATION',
                timestamp: new Date()
              });
              session.questionCount = (session.questionCount || 0) + 1;
              session.currentLevel = (selectedQuestion.level || levelToUse || session.currentLevel || 'B1').toString().toUpperCase();

              console.log('✅ Question marked as asked:', {
                questionId,
                questionCount: session.questionCount,
                totalAsked: session.askedQuestions.size
              });
            }

            result = {
              question: selectedQuestion.text || selectedQuestion.question || selectedQuestion.questionText,
              questionId: questionId,
              level: selectedQuestion.level || levelToUse,
              category: selectedQuestion.category || allowedCategories[0] || 'IMMIGRATION',
              availableCount: availableQuestions.length
            };
          }
          break;
        }

        case 'store_question_response':
          // Store question-response for immigration simulation - CRITICAL FOR MEMORY
          const ImmigrationSimulationServiceStore = require('@domain/use-cases/immigrationSimulationService');
          const activeSessionStore = ImmigrationSimulationServiceStore.getActiveSession(simulation.id);

          // Store in active session for tracking
          if (activeSessionStore && activeSessionStore.questionResponses) {
            activeSessionStore.questionResponses.set(parameters.questionId, {
              questionId: parameters.questionId,
              questionText: parameters.questionText,
              questionLevel: parameters.questionLevel || activeSessionStore.currentLevel || 'B1',
              questionCategory: parameters.questionCategory || 'IMMIGRATION',
              studentResponse: parameters.studentResponse,
              timestamp: parameters.timestamp ? new Date(parameters.timestamp) : new Date()
            });

            console.log('✅ Stored question-response in session:', {
              questionId: parameters.questionId,
              responseLength: parameters.studentResponse?.length,
              totalResponses: activeSessionStore.questionResponses.size
            });
          }

          // Also store in database for persistence
          const currentResponses = JSON.parse((simulation as any).responses || '{}');
          currentResponses[parameters.questionId] = {
            questionText: parameters.questionText,
            studentResponse: parameters.studentResponse,
            timestamp: parameters.timestamp || new Date().toISOString(),
            level: parameters.questionLevel || 'B1',
            category: parameters.questionCategory || 'IMMIGRATION'
          };

          await prisma.immigrationSimulation.update({
            where: { id: simulation.id },
            data: {
              responses: JSON.stringify(currentResponses)
            }
          });

          if (parameters.questionId === TOPIC_CAPTURE_QUESTION_ID) {
            const context = deriveImmigrationContextFromResponse(parameters.studentResponse);
            const mergedPreferences = {
              ...(activeSessionStore?.preferences || {}),
              topic: context.topic,
              normalizedTopic: context.normalizedTopic,
              country: context.countryCode || (activeSessionStore?.preferences?.country ?? null),
              requiresTopicDiscovery: false
            };

            if (activeSessionStore) {
              activeSessionStore.preferences = mergedPreferences;
              activeSessionStore.topic = context.normalizedTopic || activeSessionStore.topic;
              activeSessionStore.country = context.countryCode || activeSessionStore.country;
              activeSessionStore.needsTopicDiscovery = false;
              activeSessionStore.topicDiscoveryCompleted = true;
            }

            if (session) {
              session.preferences = mergedPreferences;
              session.topic = context.normalizedTopic || session.topic;
              session.country = context.countryCode || session.country;
              session.needsTopicDiscovery = false;
              session.topicDiscoveryCompleted = true;
            }

            let personalInfoPayload: any = {};
            let questionsData: any = {};
            try {
              const rawPersonalInfo = (simulation as any).personalInfo;
              if (rawPersonalInfo) {
                personalInfoPayload = typeof rawPersonalInfo === 'string'
                  ? JSON.parse(rawPersonalInfo)
                  : rawPersonalInfo;
              }
              const embeddedQuestionsData = personalInfoPayload?.questionsData;
              if (embeddedQuestionsData) {
                questionsData = typeof embeddedQuestionsData === 'string'
                  ? JSON.parse(embeddedQuestionsData)
                  : embeddedQuestionsData;
              }
            } catch (parseError) {
              console.warn('Failed to parse personalInfo/questionsData while updating topic:', parseError);
            }

            questionsData = {
              ...questionsData,
              topic: context.topic,
              normalizedTopic: context.normalizedTopic,
              detectedCountry: context.countryCode,
              detectedCountryLabel: context.countryLabel,
              detectedPurposeLabel: context.reasonLabel,
              updatedAt: new Date().toISOString()
            };
            personalInfoPayload = {
              ...personalInfoPayload,
              questionsData
            };

            try {
              await prisma.immigrationSimulation.update({
                where: { id: simulation.id },
                data: {
                  country: context.countryCode || (simulation as any).country,
                  immigrationType: context.immigrationType || (simulation as any).immigrationType,
                  personalInfo: JSON.stringify(personalInfoPayload)
                }
              });
            } catch (updateError) {
              console.warn('Failed to persist derived immigration context:', updateError);
            }
          }

          result = {
            success: true,
            message: 'Response stored',
            questionId: parameters.questionId,
            totalResponses: activeSessionStore?.questionResponses?.size || Object.keys(currentResponses).length
          };
          break;

        case 'analyze_response':
          // Analyze response for immigration simulation using REAL AI
          const ImmigrationSimulationServiceAnalyze = require('@domain/use-cases/immigrationSimulationService');
          const activeSessionAnalyze = ImmigrationSimulationServiceAnalyze.getActiveSession(simulation.id);

          // Get question from session if available
          let question = null;
          if (activeSessionAnalyze?.askedQuestions) {
            const askedQuestion = activeSessionAnalyze.askedQuestions.get(parameters.questionId);
            if (askedQuestion) {
              question = {
                id: parameters.questionId,
                question: askedQuestion.question || parameters.questionText,
                expectedElements: [],
                category: askedQuestion.category || 'IMMIGRATION',
                level: askedQuestion.level || 'B1'
              };
            }
          }

          // If question not in session, create a basic question object
          if (!question) {
            question = {
              id: parameters.questionId,
              question: parameters.questionText || 'Question d\'immigration',
              expectedElements: [],
              category: 'IMMIGRATION',
              level: parameters.questionLevel || activeSessionAnalyze?.currentLevel || 'B1'
            };
          }

          // Use REAL AI analysis (not mock data)
          const analysis = await ImmigrationSimulationServiceAnalyze.analyzeResponse(
            question,
            parameters.studentResponse,
            parameters.questionLevel || activeSessionAnalyze?.currentLevel || 'B1'
          );

          // Update performance scores in session
          if (activeSessionAnalyze && activeSessionAnalyze.performanceScores) {
            if (analysis.criteria) {
              activeSessionAnalyze.performanceScores.relevance.push(analysis.criteria.relevance?.score || 0);
              activeSessionAnalyze.performanceScores.completeness.push(analysis.criteria.completeness?.score || 0);
              activeSessionAnalyze.performanceScores.clarity.push(analysis.criteria.clarity?.score || 0);
              activeSessionAnalyze.performanceScores.language.push(analysis.criteria.language?.score || 0);
              activeSessionAnalyze.performanceScores.credibility.push(analysis.criteria.credibility?.score || 0);
            }
          }

          // Store analysis in question response
          if (activeSessionAnalyze?.questionResponses) {
            const responseData = activeSessionAnalyze.questionResponses.get(parameters.questionId);
            if (responseData) {
              responseData.analysis = analysis;
              activeSessionAnalyze.questionResponses.set(parameters.questionId, responseData);
            }
          }

          // Map immigration analysis to VAPI format
          result = {
            relevanceScore: analysis.criteria?.relevance?.score || 0,
            completenessScore: analysis.criteria?.completeness?.score || 0,
            clarityScore: analysis.criteria?.clarity?.score || 0,
            languageScore: analysis.criteria?.language?.score || 0,
            credibilityScore: analysis.criteria?.credibility?.score || 0,
            overallScore: analysis.score || 0,
            maxScore: analysis.maxScore || 100,
            strengths: analysis.strengths || [],
            improvements: analysis.improvements || [],
            feedback: analysis.feedback || `Score: ${analysis.score}/${analysis.maxScore || 100}. ${(analysis.improvements || []).join(', ')}`,
            followUpNeeded: analysis.followUpNeeded || false,
            suggestedFollowUp: analysis.suggestedFollowUp || null
          };

          console.log('✅ AI Analysis completed for immigration:', {
            questionId: parameters.questionId,
            overallScore: result.overallScore,
            strengths: result.strengths.length,
            improvements: result.improvements.length
          });
          break;

        case 'get_next_difficulty_level':
          // Determine next difficulty level based on performance for immigration
          const ImmigrationSimulationServiceLevel = require('@domain/use-cases/immigrationSimulationService');
          const activeSessionLevel = ImmigrationSimulationServiceLevel.getActiveSession(simulation.id);

          if (!activeSessionLevel) {
            result = { nextLevel: parameters.currentLevel || 'B1', currentLevel: parameters.currentLevel || 'B1' };
            break;
          }

          const immigrationLevel = parameters.currentLevel || activeSessionLevel.currentLevel || 'B1';
          const performanceScores = parameters.performanceScores || activeSessionLevel.performanceScores || {};

          // Calculate average scores
          const scores = {
            relevance: performanceScores.relevance && performanceScores.relevance.length > 0
              ? performanceScores.relevance.reduce((a: number, b: number) => a + b, 0) / performanceScores.relevance.length
              : 0,
            completeness: performanceScores.completeness && performanceScores.completeness.length > 0
              ? performanceScores.completeness.reduce((a: number, b: number) => a + b, 0) / performanceScores.completeness.length
              : 0,
            clarity: performanceScores.clarity && performanceScores.clarity.length > 0
              ? performanceScores.clarity.reduce((a: number, b: number) => a + b, 0) / performanceScores.clarity.length
              : 0,
            language: performanceScores.language && performanceScores.language.length > 0
              ? performanceScores.language.reduce((a: number, b: number) => a + b, 0) / performanceScores.language.length
              : 0,
            credibility: performanceScores.credibility && performanceScores.credibility.length > 0
              ? performanceScores.credibility.reduce((a: number, b: number) => a + b, 0) / performanceScores.credibility.length
              : 0
          };

          const avgScore = (
            scores.relevance + scores.completeness + scores.clarity + scores.language + scores.credibility
          ) / 5;

          const levels = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'];
          const currentIndex = levels.indexOf(immigrationLevel);
          let nextLevel = immigrationLevel;

          // Progressive difficulty adjustment
          if (avgScore >= 80 && currentIndex < levels.length - 1) {
            nextLevel = levels[currentIndex + 1]; // Increase difficulty
          } else if (avgScore < 50 && currentIndex > 0) {
            nextLevel = levels[currentIndex - 1]; // Decrease difficulty
          }

          // Update session level
          if (activeSessionLevel) {
            activeSessionLevel.currentLevel = nextLevel;
          }

          result = {
            nextLevel,
            currentLevel: immigrationLevel,
            averageScore: avgScore.toFixed(1),
            recommendation: avgScore >= 80
              ? 'Augmenter la difficulté'
              : avgScore < 50
                ? 'Maintenir ou diminuer la difficulté'
                : 'Maintenir la difficulté actuelle',
            scores: scores
          };
          break;

        case 'get_question_count':
          // Get question count from active session
          const ImmigrationSimulationService2 = require('@domain/use-cases/immigrationSimulationService');
          const activeSession2 = ImmigrationSimulationService2.getActiveSession(simulation.id);

          const questionCount = activeSession2?.questionCount || activeSession2?.askedQuestions?.size || 0;
          const responseCount = activeSession2?.questionResponses?.size || 0;
          const dbResponses = JSON.parse((simulation as any).responses || '{}');
          const dbResponseCount = Object.keys(dbResponses).length;

          result = {
            count: Math.max(questionCount, responseCount, dbResponseCount),
            askedCount: questionCount,
            responseCount: responseCount,
            dbResponseCount: dbResponseCount
          };
          break;

        default:
          return res.status(400).json({
            success: false,
            error: `Unknown function: ${functionName}`
          });
      }
    } else {
      // Voice simulation function calls (existing logic)
      switch (functionName) {
        case 'fetch_next_question':
          // ISSUE 4 FIX: Pass callId to query Prisma
          result = await voiceSimulationService.handleFetchNextQuestion(
            simulation.id,
            parameters.level || session.currentLevel,
            parameters.category,
            Array.from(session.askedQuestions.keys()),
            callId // Pass VAPI callId to query Prisma
          );
          break;

        case 'store_question_response':
          // ISSUE 4 FIX: Pass callId to update Prisma
          result = await voiceSimulationService.handleStoreQuestionResponse(
            simulation.id,
            parameters.questionId,
            parameters.questionText,
            parameters.questionLevel || session.currentLevel,
            parameters.questionCategory,
            parameters.studentResponse,
            parameters.timestamp,
            callId // Pass VAPI callId to update Prisma
          );
          break;

        case 'analyze_response':
          // PRISMA PERSISTENCE: Pass callId to query Prisma
          result = await voiceSimulationService.handleAnalyzeResponse(
            simulation.id,
            parameters.questionId,
            parameters.studentResponse,
            parameters.questionLevel || session.currentLevel,
            parameters.conversationContext,
            callId // Pass VAPI callId to query Prisma
          );
          break;

        case 'get_next_difficulty_level':
          // PRISMA PERSISTENCE: Pass callId to query Prisma
          result = await voiceSimulationService.handleGetNextDifficultyLevel(
            simulation.id,
            parameters.currentLevel || session.currentLevel,
            parameters.performanceScores,
            callId // Pass VAPI callId to query Prisma
          );
          break;

        case 'get_question_count':
          result = await voiceSimulationService.handleGetQuestionCount(simulation.id, callId);
          break;

        default:
          return res.status(400).json({
            success: false,
            error: `Unknown function: ${functionName}`
          });
      }
    }

    console.log(`✅ Function call result for ${functionName}:`, result);

    res.json({
      success: true,
      result
    });
  } catch (error: any) {
    console.error('❌ Error handling VAPI function call:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Internal server error'
    });
  }
});

// Get available time slots for booking
router.get('/available-slots', (req, res, next) => {
  console.log('🔍 ROUTE DEBUG: /available-slots route hit');
  console.log('🔍 ROUTE DEBUG: Headers:', req.headers.authorization ? 'Present' : 'Missing');
  next();
}, authenticate, async (req, res) => {
  try {
    console.log('🔍 ROUTE DEBUG: Inside available-slots handler');
    const { startDate, endDate } = req.query;
    const language = I18nService.getLanguageFromRequest(req);

    let start: Date, end: Date;

    if (startDate && endDate) {
      start = new Date(startDate as string);
      end = new Date(endDate as string);
    } else {
      // Default to next 7 days
      start = new Date();
      start.setDate(start.getDate() + 1);
      start.setHours(9, 0, 0, 0);

      end = new Date();
      end.setDate(end.getDate() + 7);
      end.setHours(18, 0, 0, 0);
    }

    const availableSlots = await voiceSimulationService.findAvailableSlots(start, end);

    res.json({
      success: true,
      data: {
        slots: availableSlots,
        count: availableSlots.length
      },
      message: language === 'fr'
        ? `${availableSlots.length} créneaux disponibles trouvés`
        : `${availableSlots.length} available slots found`
    });
  } catch (error: any) {
    const language = I18nService.getLanguageFromRequest(req);
    console.error('Error getting available slots:', error);
    res.status(400).json({
      success: false,
      message: error.message || (language === 'fr'
        ? 'Erreur lors de la recherche de créneaux'
        : 'Error finding available slots')
    });
  }
});

// Create immigration-specific VAPI assistant
router.post('/create-immigration-assistant', authenticate, async (req, res) => {
  try {
    const { voiceId, country, immigrationType, questions } = req.body;
    const language = I18nService.getLanguageFromRequest(req);

    if (!voiceId || !country || !immigrationType) {
      return res.status(400).json({
        success: false,
        message: language === 'fr'
          ? 'Paramètres manquants: voiceId, country, immigrationType requis'
          : 'Missing parameters: voiceId, country, immigrationType required'
      });
    }

    // Create immigration assistant using VAPI service
    const assistant = await vapiService.createImmigrationAssistant(
      voiceId,
      country,
      immigrationType,
      questions || [],
      language
    );

    res.json({
      success: true,
      data: assistant,
      message: language === 'fr'
        ? 'Assistant d\'immigration créé avec succès'
        : 'Immigration assistant created successfully'
    });
  } catch (error: any) {
    const language = I18nService.getLanguageFromRequest(req);
    console.error('Error creating immigration assistant:', error);
    res.status(400).json({
      success: false,
      message: error.message || (language === 'fr'
        ? 'Erreur lors de la création de l\'assistant'
        : 'Error creating assistant')
    });
  }
});

// Start a voice simulation (supports temporary token access)
router.post('/start/:simulationId', temporaryOrRegularAuth('voice'), async (req, res) => {
  try {
    const { simulationId } = req.params;
    console.log('🎤 POST /start/:simulationId - Route hit', { simulationId, userId: req.user?.userId });

    const result = await voiceSimulationService.startSimulation(simulationId);
    console.log('✅ POST /start/:simulationId - Simulation started successfully', { simulationId, assistantId: result?.assistantId });

    res.json({
      success: true,
      data: result
    });
  } catch (error: any) {
    // Handle database connection errors
    if (error?.code === 'P1001' || error?.message?.includes('Can\'t reach database')) {
      console.error('❌ Database connection error in POST /start:', error);
      return res.status(503).json({
        success: false,
        code: 'DATABASE_UNAVAILABLE',
        message: 'Database connection error. Please try again later.'
      });
    }

    console.error('❌ Error in POST /start:', error);
    res.status(400).json({
      success: false,
      code: 'SIMULATION_START_ERROR',
      message: error.message || 'Failed to start simulation'
    });
  }
});

// Anti-cheat event recording (tab switch, mic mute, etc.)
// Best-effort logging - never fails the call if logging fails
router.post('/cheat-event/:simulationId', temporaryOrRegularAuth('voice'), async (req, res) => {
  try {
    const { simulationId } = req.params;
    const { type, count, timestamp } = req.body || {};
    if (!type) return res.status(400).json({ success: false, message: 'type required' });

    const sim = await prisma.voiceSimulation.findUnique({
      where: { id: simulationId },
      select: { resultsData: true }
    });
    if (!sim) return res.status(404).json({ success: false, message: 'Simulation not found' });

    const existing = (sim.resultsData as any) || {};
    const cheatEvents = Array.isArray(existing.cheatEvents) ? existing.cheatEvents : [];
    cheatEvents.push({ type, count: count || 1, timestamp: timestamp || new Date().toISOString() });

    await prisma.voiceSimulation.update({
      where: { id: simulationId },
      data: { resultsData: { ...existing, cheatEvents } as any }
    });

    return res.json({ success: true });
  } catch (error: any) {
    console.error('cheat-event logging failed:', error?.message);
    // Never block the simulation - just acknowledge
    return res.json({ success: false, message: 'logged-best-effort' });
  }
});

// Update VAPI callId after frontend receives the real one
router.post('/update-call-id/:simulationId', temporaryOrRegularAuth('voice'), async (req, res) => {
  try {
    const { simulationId } = req.params;
    const { callId } = req.body;

    // Extract userId from either regular auth or temporary auth
    const temporaryAuth = (req as any).temporaryAuth;
    let userId: string | null = req.user?.userId || req.user?.id || null;

    // If using temporary auth, get userId from temporaryAuth
    if (!userId && temporaryAuth) {
      userId = temporaryAuth.userId;
    }

    const tempSimulationId = temporaryAuth?.simulationId;
    const allowViaTemporaryToken = !userId && tempSimulationId === simulationId;

    console.log('🔄 POST /update-call-id/:simulationId - Route hit', {
      simulationId,
      callId,
      userId,
      hasTemporaryAuth: !!temporaryAuth,
      tempSimulationId,
      allowViaTemporaryToken
    });

    if (!callId) {
      console.warn('⚠️ POST /update-call-id - Missing callId');
      return res.status(400).json({
        success: false,
        message: 'Call ID is required'
      });
    }

    // Validate callId format - reject fake IDs
    if (callId.startsWith('web-call-')) {
      console.warn('⚠️ POST /update-call-id - Rejected fake callId:', callId);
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
      console.warn('⚠️ POST /update-call-id - Invalid callId format:', callId.substring(0, 20));
      return res.status(400).json({
        success: false,
        message: `Invalid callId format: expected "call_..." but got "${callId.substring(0, 20)}..."`
      });
    }

    // Allow if we have userId OR if temporary token matches simulationId
    if (!userId && !allowViaTemporaryToken) {
      console.warn('⚠️ POST /update-call-id - Missing userId and temporary token mismatch', {
        hasUserId: !!userId,
        hasTemporaryAuth: !!temporaryAuth,
        tempSimulationId,
        requestedSimulationId: simulationId,
        match: tempSimulationId === simulationId
      });
      return res.status(401).json({
        success: false,
        message: 'User not authenticated or simulation ID mismatch'
      });
    }

    // Pass allowWithoutUser flag if using temporary token
    const result = await voiceSimulationService.updateCallId(
      simulationId,
      userId,
      callId,
      allowViaTemporaryToken
    );
    console.log('✅ POST /update-call-id - Call ID updated successfully', { simulationId, callId, userId: userId || 'temporary' });

    res.json({
      success: true,
      data: result,
      message: 'Call ID updated successfully'
    });
  } catch (error: any) {
    console.error('❌ Error updating call ID:', error);
    res.status(400).json({
      success: false,
      message: error.message || 'Failed to update call ID'
    });
  }
});

// End a voice simulation (supports temporary token access)
router.post('/end/:simulationId', temporaryOrRegularAuth('voice'), async (req, res) => {
  try {
    const { simulationId } = req.params;
    const { callId, transcript } = req.body || {};

    const result = await voiceSimulationService.endSimulation(simulationId, callId, transcript);

    res.json({
      success: true,
      data: result
    });
  } catch (error: any) {
    res.status(400).json({
      success: false,
      message: error.message
    });
  }
});

// Get a specific voice simulation (supports temporary token access)
// NOTE: This catch-all route MUST be placed AFTER all specific routes
router.get('/:simulationId', temporaryOrRegularAuth('voice'), async (req, res) => {
  try {
    const { simulationId } = req.params;
    // CRITICAL: Extract userId properly - check both userId and id fields for compatibility
    const userId = (req.user as any)?.userId || req.user?.id;

    if (!userId) {
      console.error('❌ No userId found in token (GET /:simulationId):', {
        user: req.user,
        hasId: !!req.user?.id,
        hasUserId: !!(req.user as any)?.userId,
        temporaryAuth: req.temporaryAuth
      });
      return res.status(401).json({
        success: false,
        message: 'User ID not found in token'
      });
    }

    console.log('🔍 GET /:simulationId - Fetching simulation:', {
      simulationId,
      userId,
      userFromToken: {
        id: req.user?.id,
        userId: (req.user as any)?.userId,
        hasTemporaryAuth: !!req.temporaryAuth
      }
    });

    const result = await voiceSimulationService.getSimulation(simulationId, userId);

    res.json({
      success: true,
      data: result
    });
  } catch (error: any) {
    // Handle database connection errors
    if (error?.code === 'P1001' || error?.message?.includes('Can\'t reach database')) {
      console.error('❌ Database connection error in GET /:simulationId:', error);
      return res.status(503).json({
        success: false,
        code: 'DATABASE_UNAVAILABLE',
        message: 'Database connection error. Please try again later.'
      });
    }

    // Handle not found errors
    if (error?.code === 'P2025' || error?.message?.includes('not found')) {
      return res.status(404).json({
        success: false,
        code: 'SIMULATION_NOT_FOUND',
        message: error.message || 'Simulation not found'
      });
    }

    console.error('❌ Error in GET /:simulationId:', error);
    res.status(500).json({
      success: false,
      code: 'INTERNAL_ERROR',
      message: error.message || 'Failed to load simulation'
    });
  }
});

// DUPLICATE ROUTES REMOVED - using the ones defined earlier in the file

// Get all sujets from question bank (where AI extracted content is stored)
router.get('/question-bank/sujets', async (req, res) => {
  try {
    // Get all question banks where AI extracted content is stored
    const questionBanks = await prisma.questionBank.findMany({
      where: {
        isActive: true,
        OR: [
          { category: 'GENERAL' }, // Voice simulation questions
          { category: 'IMMIGRATION' } // Immigration simulation questions (shared access)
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

    console.log(`📚 Found ${questionBanks.length} question banks for voice simulation (shared with immigration)`);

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

    console.log(`📝 Found ${sujets.length} sujets from question banks`);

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

console.log('🔍 VOICE SIMULATION ROUTES: Exporting router with', router.stack.length, 'routes');

export default router;
