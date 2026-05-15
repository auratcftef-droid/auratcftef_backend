import express, { Request, Response, NextFunction } from 'express';
import { prisma } from '@infrastructure/prisma/connection';
import { UserRole, QuestionCategory } from '@prisma/client';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import pdfParse from 'pdf-parse';
import { authenticate, authorize, optionalAuthenticate } from '@interfaces/http/middleware/auth';
import { LevelDeterminationService } from '@domain/use-cases/LevelDeterminationService';
import { AIService } from '@domain/use-cases/AiService';
import { extractTextFromPDF } from '@shared/utils/pdfExtractor';
import { logger } from '@shared/utils/logger';

const router = express.Router();

// Configure multer for file uploads
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const uploadDir = 'uploads/ai-files/';
    if (!fs.existsSync(uploadDir)) {
      fs.mkdirSync(uploadDir, { recursive: true });
    }
    cb(null, uploadDir);
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    cb(null, file.fieldname + '-' + uniqueSuffix + path.extname(file.originalname));
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 50 * 1024 * 1024 }, // 50MB limit
  fileFilter: (req, file, cb) => {
    const allowedTypes = [
      'application/pdf',
      'text/plain',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      // Audio types
      'audio/mpeg',
      'audio/mp3',
      'audio/wav',
      'audio/wave',
      'audio/x-wav',
      'audio/ogg',
      'audio/webm',
      'audio/mp4',
      'audio/m4a',
      'audio/x-m4a'
    ];
    if (allowedTypes.includes(file.mimetype) || file.mimetype.startsWith('audio/')) {
      cb(null, true);
    } else {
      cb(new Error('Invalid file type. Only PDF, TXT, DOC, DOCX, and audio files (MP3, WAV, OGG, etc.) are allowed.'));
    }
  }
});

const normalizeQuestionCategory = (category?: string): QuestionCategory => {
  const normalized = (category || '').toLowerCase();

  // Map to Prisma QuestionCategory enum values: GENERAL, IMMIGRATION, WORK, DAILY_LIFE, ACADEMIC, BUSINESS
  const mapping: Record<string, QuestionCategory> = {
    'expression_ecrite': 'ACADEMIC' as QuestionCategory, // Writing is academic
    'expression_orale': 'ACADEMIC' as QuestionCategory, // Oral is academic
    'comprehension_ecrite': 'ACADEMIC' as QuestionCategory, // Reading is academic
    'comprehension_orale': 'ACADEMIC' as QuestionCategory, // Listening is academic
    'vocabulary': 'ACADEMIC' as QuestionCategory,
    'grammar': 'ACADEMIC' as QuestionCategory,
    'tcf_tef': 'IMMIGRATION' as QuestionCategory, // TCF/TEF is for immigration
    'general': 'GENERAL' as QuestionCategory,
    'writing': 'ACADEMIC' as QuestionCategory,
    'oral': 'ACADEMIC' as QuestionCategory,
    'reading': 'ACADEMIC' as QuestionCategory,
    'listening': 'ACADEMIC' as QuestionCategory,
    'immigration': 'IMMIGRATION' as QuestionCategory,
    'work': 'WORK' as QuestionCategory,
    'business': 'BUSINESS' as QuestionCategory,
    'daily_life': 'DAILY_LIFE' as QuestionCategory,
    'academic': 'ACADEMIC' as QuestionCategory
  };

  // Check if normalized value exists in mapping
  if (mapping[normalized]) {
    return mapping[normalized];
  }

  // Check if uppercase version matches enum values
  const upperCategory = category?.toUpperCase();
  const validEnums: QuestionCategory[] = ['GENERAL', 'IMMIGRATION', 'WORK', 'DAILY_LIFE', 'ACADEMIC', 'BUSINESS'];
  if (upperCategory && validEnums.includes(upperCategory as QuestionCategory)) {
    return upperCategory as QuestionCategory;
  }

  // Default to GENERAL (valid enum value)
  return 'GENERAL' as QuestionCategory;
};

/**
 * @route GET /api/ai/feedbacks
 * @desc Get AI feedbacks for authenticated user
 * @access Private
 */
router.get('/feedbacks', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    // Get userId from req.user - check both id and userId properties
    const userId = (req.user as any)?.userId || (req.user as any)?.id;

    if (!userId) {
      console.error('❌ User ID not found in AI feedbacks request');
      return res.status(401).json({
        success: false,
        error: { message: 'User not authenticated', statusCode: 401 }
      });
    }

    console.log('📋 Fetching AI feedbacks for user:', userId);

    // Fetch feedbacks with optional relations (some might not have simulationResult or voiceSimulation)
    // Note: Prisma generates camelCase accessors, so AIFeedback becomes aIFeedback
    // Only include voiceSimulation if the relation exists (optional)
    let feedbacks: any[] = [];
    try {
      feedbacks = await (prisma as any).aIFeedback.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' }
        // Remove include for voiceSimulation if it doesn't exist or causes errors
        // We'll handle simulation info separately if needed
      });
    } catch (prismaError: any) {
      console.error('❌ Prisma error fetching AI feedbacks:', {
        error: prismaError.message,
        code: prismaError.code,
        meta: prismaError.meta
      });
      // Return empty array if query fails
      feedbacks = [];
    }

    console.log(`✅ Found ${feedbacks.length} feedbacks for user ${userId}`);

    // Transform feedbacks with safe access to optional relations
    const transformedFeedbacks = feedbacks.map(feedback => {
      // Determine simulation title from various sources
      let simulationTitle = 'Unknown Simulation';

      // Check if feedback has voiceSimulationId and fetch it separately if needed
      // For now, use submissionType or default title
      if (feedback.submissionType) {
        simulationTitle = `Soumission ${feedback.submissionType}`;
      } else if (feedback.voiceSimulationId) {
        simulationTitle = `Simulation Vocale #${feedback.voiceSimulationId.substring(0, 8)}`;
      } else {
        simulationTitle = `Feedback #${feedback.id.substring(0, 8)}`;
      }

      // Calculate percentage safely
      const percentage = feedback.maxScore && feedback.maxScore > 0
        ? Math.round((feedback.aiScore / feedback.maxScore) * 100)
        : feedback.aiScore || 0;

      return {
        id: feedback.id,
        simulationTitle,
        submissionDate: feedback.createdAt.toISOString(),
        aiScore: feedback.aiScore || 0,
        maxScore: feedback.maxScore || 100,
        percentage,
        aiConfidence: feedback.aiConfidence || 0,
        status: feedback.status,
        feedback: {
          overall: feedback.overallFeedback || '',
          strengths: (feedback.strengths as string[]) || [],
          weaknesses: (feedback.weaknesses as string[]) || [],
          recommendations: (feedback.recommendations as string[]) || [],
          detailedAnalysis: (feedback.detailedAnalysis as any) || {}
        },
        originalWork: {
          type: feedback.submissionType || 'general',
          content: feedback.submissionContent || '',
          fileUrl: feedback.submissionFileUrl || null
        },
        humanReview: feedback.humanReviewerId ? {
          tutorName: feedback.humanReviewerName || 'Expert Tutor',
          tutorFeedback: feedback.humanFeedback || '',
          reviewDate: feedback.humanReviewDate?.toISOString() || '',
          finalScore: feedback.humanScore || feedback.aiScore || 0
        } : undefined
      };
    });

    res.json({
      success: true,
      data: transformedFeedbacks
    });
  } catch (error: any) {
    const userId = (req.user as any)?.userId || (req.user as any)?.id;
    console.error('❌ Error fetching AI feedbacks:', {
      error: error.message,
      stack: error.stack,
      userId
    });
    res.status(500).json({
      success: false,
      error: {
        message: error.message || 'Failed to fetch AI feedbacks',
        statusCode: 500
      }
    });
  }
});

/**
 * @route GET /api/ai/feedbacks/:id
 * @desc Get specific AI feedback by ID
 * @access Private
 */
router.get('/feedbacks/:id', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    // Get userId from req.user - check both id and userId properties
    const userId = (req.user as any)?.userId || (req.user as any)?.id;

    if (!userId) {
      return res.status(401).json({
        success: false,
        error: { message: 'User not authenticated', statusCode: 401 }
      });
    }

    const feedback = await (prisma as any).aIFeedback.findFirst({
      where: {
        id,
        userId
      },
      include: {
        simulationResult: {
          include: {
            testAttempt: {
              include: {
                test: true
              }
            }
          }
        }
      }
    });

    if (!feedback) {
      return res.status(404).json({
        success: false,
        error: { message: 'Feedback not found' }
      });
    }

    const transformedFeedback = {
      id: feedback.id,
      overallScore: feedback.aiScore,
      maxScore: feedback.maxScore,
      confidence: feedback.aiConfidence,
      canGradeTo100Percent: feedback.status !== 'PENDING_HUMAN',
      overallFeedback: feedback.overallFeedback,
      strengths: feedback.strengths as string[],
      weaknesses: feedback.weaknesses as string[],
      recommendations: feedback.recommendations as string[],
      detailedAnalysis: feedback.detailedAnalysis as any,
      status: feedback.status,
      createdAt: feedback.createdAt.toISOString(),
      simulationTitle: feedback.simulationResult?.testAttempt?.test?.title || 'Unknown Simulation'
    };

    res.json({
      success: true,
      data: transformedFeedback
    });
  } catch (error) {
    next(error);
  }
});

/**
 * @route POST /api/ai/feedbacks
 * @desc Create AI feedback for a submission
 * @access Private
 */
router.post('/feedbacks', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    // Get userId from req.user - check both id and userId properties
    const userId = (req.user as any)?.userId || (req.user as any)?.id;

    if (!userId) {
      return res.status(401).json({
        success: false,
        error: { message: 'User not authenticated', statusCode: 401 }
      });
    }

    const {
      simulationResultId,
      submissionType,
      submissionContent,
      submissionFileUrl
    } = req.body;

    // Generate AI feedback (mock implementation)
    const aiAnalysis = await generateAIFeedback(submissionContent, submissionType);

    const feedback = await (prisma as any).aIFeedback.create({
      data: {
        userId,
        simulationResultId,
        submissionType,
        submissionContent,
        submissionFileUrl,
        aiScore: aiAnalysis.score,
        maxScore: 100,
        aiConfidence: aiAnalysis.confidence,
        overallFeedback: aiAnalysis.overall,
        strengths: aiAnalysis.strengths,
        weaknesses: aiAnalysis.weaknesses,
        recommendations: aiAnalysis.recommendations,
        detailedAnalysis: aiAnalysis.detailedAnalysis,
        status: 'AI_COMPLETED'
      }
    });

    res.json({
      success: true,
      data: feedback
    });
  } catch (error) {
    next(error);
  }
});

/**
 * @route GET /api/ai/feedbacks/:id/report
 * @desc Generate and download feedback report
 * @access Private
 */
router.get('/feedbacks/:id/report', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    // Get userId from req.user - check both id and userId properties
    const userId = (req.user as any)?.userId || (req.user as any)?.id;

    if (!userId) {
      return res.status(401).json({
        success: false,
        error: { message: 'User not authenticated', statusCode: 401 }
      });
    }

    const feedback = await (prisma as any).aIFeedback.findFirst({
      where: {
        id,
        userId
      },
      include: {
        simulationResult: {
          include: {
            testAttempt: {
              include: {
                test: true
              }
            }
          }
        }
      }
    });

    if (!feedback) {
      return res.status(404).json({
        success: false,
        error: { message: 'Feedback not found' }
      });
    }

    // Generate PDF report (mock implementation)
    const reportBuffer = await generatePDFReport(feedback);

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="feedback-report-${id}.pdf"`);
    res.send(reportBuffer);
  } catch (error) {
    next(error);
  }
});

/**
 * @route POST /api/ai/analyze-document
 * @desc Analyze uploaded document with AI
 * @access Private
 */
router.post('/analyze-document', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { documentUrl, documentType, contentId } = req.body;

    // Extract text from document
    const extractedText = await extractTextFromDocument(documentUrl, documentType);

    // Analyze with AI
    const analysis = await analyzeDocumentWithAI(extractedText);

    // Store in question bank for AI assistant
    await (prisma as any).questionBank.create({
      data: {
        content: extractedText,
        contentType: documentType || 'DOCUMENT',
        level: 'B1', // Default level, can be determined by AI
        contentId,
        extractedText,
        aiAnalysis: analysis,
        documentUrl,
        documentType,
        createdAt: new Date()
      }
    });

    res.json({
      success: true,
      data: {
        extractedText,
        analysis,
        message: 'Document analyzed and stored in question bank'
      }
    });
  } catch (error) {
    next(error);
  }
});

/**
 * @route GET /api/ai/assistant/context
 * @desc Get context for AI assistant from question bank
 * @access Private
 */
router.get('/assistant/context', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { query, limit = 10 } = req.query;

    const contextEntries = await (prisma as any).questionBank.findMany({
      where: query ? {
        OR: [
          { extractedText: { contains: query as string, mode: 'insensitive' } },
          { aiAnalysis: { path: ['summary'], string_contains: query as string } }
        ]
      } : {},
      take: parseInt(limit as string),
      orderBy: { createdAt: 'desc' }
    });

    res.json({
      success: true,
      data: contextEntries
    });
  } catch (error) {
    next(error);
  }
});

// Helper functions
async function generateAIFeedback(content: string, type: string) {
  // Mock AI analysis - in production, this would call actual AI service
  if (!content || typeof content !== 'string') {
    content = 'Sample content for analysis';
  }
  const wordCount = content.split(' ').length;
  const score = Math.min(100, Math.max(20, 60 + Math.random() * 30));

  return {
    score: Math.round(score),
    confidence: Math.random() * 0.3 + 0.7, // 70-100% confidence
    overall: `Votre travail montre une bonne compréhension du sujet. Vous avez écrit ${wordCount} mots avec une structure claire.`,
    strengths: [
      'Bonne structure générale',
      'Vocabulaire approprié',
      'Idées bien développées'
    ],
    weaknesses: [
      'Quelques erreurs grammaticales',
      'Transitions à améliorer',
      'Conclusion pourrait être renforcée'
    ],
    recommendations: [
      'Pratiquez les temps verbaux',
      'Utilisez plus de connecteurs logiques',
      'Relisez votre travail avant de soumettre'
    ],
    detailedAnalysis: {
      grammar: {
        score: Math.round(score * 0.9),
        feedback: 'Grammaire généralement correcte avec quelques erreurs mineures'
      },
      vocabulary: {
        score: Math.round(score * 1.1),
        feedback: 'Bon usage du vocabulaire avec quelques répétitions'
      },
      structure: {
        score: Math.round(score * 0.95),
        feedback: 'Structure claire et logique'
      },
      coherence: {
        score: Math.round(score * 0.85),
        feedback: 'Idées bien liées mais transitions à améliorer'
      }
    }
  };
}

async function generatePDFReport(feedback: any): Promise<Buffer> {
  // Mock PDF generation - in production, use a library like puppeteer or pdfkit
  const reportContent = `
    Rapport de Feedback IA
    
    Simulation: ${feedback.simulationResult?.testAttempt?.test?.title}
    Score: ${feedback.aiScore}/${feedback.maxScore}
    Date: ${feedback.createdAt.toLocaleDateString()}
    
    Feedback: ${feedback.overallFeedback}
    
    Points forts:
    ${(feedback.strengths as string[]).map(s => `- ${s}`).join('\n')}
    
    Points à améliorer:
    ${(feedback.weaknesses as string[]).map(w => `- ${w}`).join('\n')}
    
    Recommandations:
    ${(feedback.recommendations as string[]).map(r => `- ${r}`).join('\n')}
  `;

  return Buffer.from(reportContent, 'utf-8');
}

async function extractTextFromDocument(url: string, type: string): Promise<string> {
  // Mock text extraction - in production, use appropriate libraries
  return `Extracted text from ${type} document at ${url}. This would contain the actual document content.`;
}

async function analyzeDocumentWithAI(text: string) {
  // Mock AI analysis - in production, call actual AI service
  return {
    summary: `Document summary: ${text.substring(0, 100)}...`,
    keyPoints: ['Point 1', 'Point 2', 'Point 3'],
    difficulty: 'Intermediate',
    topics: ['Grammar', 'Vocabulary', 'Reading Comprehension']
  };
}

/**
 * @route POST /api/ai/feedbacks/:id/request-review
 * @desc Request human review for AI feedback
 * @access Private
 */
router.post('/feedbacks/:id/request-review', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    // Get userId from req.user - check both id and userId properties
    const userId = (req.user as any)?.userId || (req.user as any)?.id;

    if (!userId) {
      return res.status(401).json({
        success: false,
        error: { message: 'User not authenticated', statusCode: 401 }
      });
    }

    // Check if feedback exists and belongs to user
    const feedback = await (prisma as any).aIFeedback.findFirst({
      where: {
        id,
        userId
      }
    });

    if (!feedback) {
      return res.status(404).json({
        success: false,
        error: { message: 'Feedback not found' }
      });
    }

    // Update status to request human review
    const updatedFeedback = await (prisma as any).aIFeedback.update({
      where: { id },
      data: {
        status: 'PENDING_HUMAN'
      }
    });

    res.json({
      success: true,
      data: {
        id: updatedFeedback.id,
        status: updatedFeedback.status,
        message: 'Human review requested successfully'
      }
    });
  } catch (error) {
    next(error);
  }
});

/**
 * @route GET /api/ai/level-assessment
 * @desc Get AI-powered level assessment for student
 * @access Private
 */
router.get('/level-assessment', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    // Get userId from req.user - check both id and userId properties
    const userId = (req.user as any)?.userId || (req.user as any)?.id;

    if (!userId) {
      return res.status(401).json({
        success: false,
        error: { message: 'User not authenticated', statusCode: 401 }
      });
    }

    // Get comprehensive level assessment
    const assessment = await LevelDeterminationService.determineStudentLevel(userId);

    res.json({
      success: true,
      data: assessment
    });
  } catch (error) {
    next(error);
  }
});

/**
 * @route POST /api/ai/assess-level
 * @desc Assess student level based on responses
 * @access Private
 */
router.post('/assess-level', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    // Get userId from req.user - check both id and userId properties
    const userId = (req.user as any)?.userId || (req.user as any)?.id;

    if (!userId) {
      return res.status(401).json({
        success: false,
        error: { message: 'User not authenticated', statusCode: 401 }
      });
    }
    const { responses } = req.body;

    // Mock level assessment - in production, this would use actual AI
    const totalQuestions = responses?.length || 1;
    const correctAnswers = Math.floor(totalQuestions * (0.6 + Math.random() * 0.3));
    const accuracy = (correctAnswers / totalQuestions) * 100;

    let level = 'A1';
    if (accuracy >= 90) level = 'C2';
    else if (accuracy >= 80) level = 'C1';
    else if (accuracy >= 70) level = 'B2';
    else if (accuracy >= 60) level = 'B1';
    else if (accuracy >= 50) level = 'A2';

    const assessment = {
      level,
      accuracy: Math.round(accuracy),
      totalQuestions,
      correctAnswers,
      recommendations: [
        `Votre niveau estimé est ${level}`,
        'Continuez à pratiquer pour améliorer vos compétences',
        'Concentrez-vous sur les domaines où vous avez des difficultés'
      ]
    };

    res.json({
      success: true,
      data: assessment,
      message: 'Level assessment completed successfully'
    });
  } catch (error) {
    next(error);
  }
});

/**
 * @route POST /api/ai/level-assessment/update
 * @desc Update student level based on new test results
 * @access Private
 */
router.post('/level-assessment/update', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    // Get userId from req.user - check both id and userId properties
    const userId = (req.user as any)?.userId || (req.user as any)?.id;

    if (!userId) {
      return res.status(401).json({
        success: false,
        error: { message: 'User not authenticated', statusCode: 401 }
      });
    }
    const { testAttemptId } = req.body;

    // Trigger level reassessment after new test
    const assessment = await LevelDeterminationService.determineStudentLevel(userId);

    res.json({
      success: true,
      data: {
        message: 'Level assessment updated successfully',
        assessment
      }
    });
  } catch (error) {
    next(error);
  }
});

/**
 * @route   POST /api/ai/feedback
 * @desc    Create AI feedback for student submission (single endpoint)
 * @access Private
 */
router.post('/feedback', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    // Get userId from req.user - check both id and userId properties
    const userId = (req.user as any)?.userId || (req.user as any)?.id;

    if (!userId) {
      return res.status(401).json({
        success: false,
        error: { message: 'User not authenticated', statusCode: 401 }
      });
    }
    const {
      submissionType,
      submissionContent,
      simulationResultId,
      // Also accept alternative field names for compatibility
      type,
      content
    } = req.body;

    // Use alternative field names if primary ones are not provided
    const finalSubmissionType = submissionType || type || 'general';
    const finalSubmissionContent = submissionContent || content || 'Sample content';

    // Generate AI feedback (mock implementation)
    const aiAnalysis = await generateAIFeedback(finalSubmissionContent, finalSubmissionType);

    const feedback = await (prisma as any).aIFeedback.create({
      data: {
        userId,
        simulationResultId,
        submissionType: finalSubmissionType,
        submissionContent: finalSubmissionContent,
        aiScore: Math.round(aiAnalysis.score),
        aiConfidence: aiAnalysis.confidence,
        overallFeedback: aiAnalysis.overall,
        strengths: aiAnalysis.strengths,
        weaknesses: aiAnalysis.weaknesses,
        recommendations: aiAnalysis.recommendations,
        detailedAnalysis: aiAnalysis.detailedAnalysis || {},
        status: 'AI_COMPLETED'
      }
    });

    res.json({
      success: true,
      data: feedback,
      message: 'AI feedback generated successfully'
    });
  } catch (error) {
    next(error);
  }
});

/**
 * @route   POST /api/ai/feedback/:id/submit-for-review
 * @desc    Submit AI feedback for human review via marketplace
 * @access Private
 */
router.post('/feedback/:id/submit-for-review', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    // Get userId from req.user - check both id and userId properties
    const userId = (req.user as any)?.userId || (req.user as any)?.id;

    if (!userId) {
      return res.status(401).json({
        success: false,
        error: { message: 'User not authenticated', statusCode: 401 }
      });
    }
    const { selectedTutorId, message } = req.body;

    // Check if feedback exists and belongs to user
    const feedback = await (prisma as any).aIFeedback.findFirst({
      where: {
        id,
        userId
      },
      include: {
        user: true
      }
    });

    if (!feedback) {
      return res.status(404).json({
        success: false,
        error: { message: 'Feedback not found' }
      });
    }

    // Create a marketplace request for expertise review
    const reviewRequest = await (prisma as any).marketplaceRequest.create({
      data: {
        studentId: userId,
        tutorId: selectedTutorId,
        requestType: 'EXPERTISE',
        subject: `Review AI Feedback - ${feedback.submissionType || 'Feedback'}`,
        description: message || 'Please review my AI feedback',
        feedbackId: id,
        status: 'PENDING',
        urgency: 'MEDIUM'
      }
    });

    // Update feedback status
    await (prisma as any).aIFeedback.update({
      where: { id },
      data: {
        status: 'PENDING_HUMAN'
      }
    });

    res.json({
      success: true,
      data: {
        reviewRequestId: reviewRequest.id,
        status: 'PENDING',
        message: 'Review request submitted successfully'
      }
    });
  } catch (error) {
    next(error);
  }
});

/**
 * @route   POST /api/ai/chat
 * @desc    AI chat assistant for students and course content
 * @access Private
 */
router.post('/chat', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { message, context } = req.body;
    // Get userId from req.user - check both id and userId properties
    const userId = (req.user as any)?.userId || (req.user as any)?.id;

    if (!userId) {
      return res.status(401).json({
        success: false,
        error: { message: 'User not authenticated', statusCode: 401 }
      });
    }

    // If context is provided, use course-specific AI chat
    if (context && context.lessonTitle && context.courseTitle) {
      const result = await AIService.generateChatResponse(message, context);
      return res.json({
        success: true,
        data: result
      });
    }

    // Otherwise, use general AI chat
    const aiResponse = {
      message: `Bonjour! J'ai analysé votre message: "${message}". Pour améliorer votre français, je recommande de pratiquer régulièrement la lecture, l'écriture et la conversation. Voulez-vous des exercices spécifiques pour le TCF/TEF?`,
      suggestions: [
        "Exercices de grammaire",
        "Pratique de l'oral",
        "Tests de niveau",
        "Vocabulaire thématique"
      ],
      userId,
      timestamp: new Date().toISOString()
    };

    res.json({
      success: true,
      data: aiResponse,
      message: 'AI chat response generated'
    });
  } catch (error) {
    next(error);
  }
});

/**
 * @route   POST /api/ai/generate-notes
 * @desc    Generate AI notes for course content
 * @access Private
 */
router.post('/generate-notes', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { content, lessonTitle, courseTitle } = req.body;

    if (!content || !lessonTitle || !courseTitle) {
      return res.status(400).json({
        success: false,
        error: 'Missing required fields: content, lessonTitle, courseTitle'
      });
    }

    const { transcription } = req.body;
    const result = await AIService.generateNotes(content, lessonTitle, courseTitle, transcription);

    res.json({
      success: true,
      data: result
    });
  } catch (error) {
    next(error);
  }
});

/**
 * @route   POST /api/ai/generate-questions
 * @desc    Generate AI questions for course content
 * @access Private
 */
router.post('/generate-questions', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const {
      content,
      lessonTitle,
      courseTitle,
      questionCount = 5,
      questionTypes = ["multiple-choice", "true-false", "short-answer"],
      level,
      category,
      difficulty,
      existingQuestions // ✅ Extract existing questions
    } = req.body;

    if (!content || !lessonTitle || !courseTitle) {
      return res.status(400).json({
        success: false,
        error: 'Missing required fields: content, lessonTitle, courseTitle'
      });
    }

    // Validate question count
    const validQuestionCount = Math.min(Math.max(1, questionCount), 30);

    const { transcription, minWords, maxWords, writingType } = req.body;

    // Parse existingQuestions if it's a string (JSON)
    let parsedExistingQuestions: string[] = []
    if (existingQuestions) {
      if (typeof existingQuestions === 'string') {
        try {
          parsedExistingQuestions = JSON.parse(existingQuestions)
        } catch {
          parsedExistingQuestions = [existingQuestions]
        }
      } else if (Array.isArray(existingQuestions)) {
        parsedExistingQuestions = existingQuestions
      }
    }

    const result = await AIService.generateQuestions(
      content,
      lessonTitle,
      courseTitle,
      validQuestionCount,
      questionTypes,
      category,
      difficulty,
      transcription,
      undefined, // audioUrl
      undefined, // videoUrl
      minWords,
      maxWords,
      writingType,
      parsedExistingQuestions // ✅ Pass existing questions
    );

    console.log('✅ AI Questions Generated:', {
      questionCount: result.questions?.length || 0,
      lessonTitle,
      courseTitle,
      validQuestionCount,
      firstQuestion: result.questions?.[0]
    });

    const responseData = {
      success: true,
      data: {
        questions: result.questions || []
      },
      message: `${result.questions?.length || 0} questions générées avec succès`
    };

    console.log('📤 Sending response:', {
      success: responseData.success,
      questionCount: responseData.data.questions.length,
      hasQuestions: responseData.data.questions.length > 0
    });

    res.json(responseData);
  } catch (error) {
    next(error);
  }
});

/**
 * @route   POST /api/ai/generate-questions-from-file
 * @desc    Generate AI questions from uploaded file (PDF, TXT, DOC, DOCX)
 * @access Private
 */
router.post('/generate-questions-from-file', authenticate, upload.single('file'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.file) {
      return res.status(400).json({
        success: false,
        error: 'No file uploaded'
      });
    }

    const {
      lessonTitle,
      courseTitle,
      questionCount = 5,
      difficulty = 'medium',
      category = 'GENERAL',
      level = 'B1'
    } = req.body;

    console.log('📄 File upload request:', {
      fileName: req.file?.originalname,
      fileSize: req.file?.size,
      fileType: req.file?.mimetype,
      lessonTitle,
      courseTitle,
      questionCount,
      difficulty,
      category,
      level
    });

    if (!lessonTitle || !courseTitle) {
      // Clean up uploaded file
      if (fs.existsSync(req.file.path)) {
        fs.unlinkSync(req.file.path);
      }
      return res.status(400).json({
        success: false,
        error: 'Missing required fields: lessonTitle, courseTitle'
      });
    }

    let extractedText = '';

    // Extract text based on file type
    if (req.file.mimetype === 'application/pdf') {
      console.log('📖 Extracting text from PDF using pdfExtractor (with OCR support)...');
      try {
        // Use pdfExtractor which supports OCR fallback for scanned PDFs
        const extractionResult = await extractTextFromPDF(req.file.path);
        extractedText = extractionResult.text;
        console.log(`✅ Extracted ${extractedText.length} characters from PDF (${extractionResult.pageCount} pages)`);
        console.log(`   Extraction method: ${extractionResult.extractionMethod}`);

        // Log first and last 500 chars to verify full extraction
        if (extractedText.length > 1000) {
          console.log(`📄 PDF Preview - First 500 chars: ${extractedText.substring(0, 500)}...`);
          console.log(`📄 PDF Preview - Last 500 chars: ...${extractedText.substring(extractedText.length - 500)}`);
        } else {
          console.log(`📄 Full PDF content: ${extractedText}`);
        }

        // Verify extraction completeness - check for PARTIE 1 and PARTIE 2
        const normalizedText = extractedText.toLowerCase();
        const hasPartie1 = normalizedText.includes('partie 1') ||
          normalizedText.includes('partie1') ||
          normalizedText.includes('compréhension écrite') ||
          normalizedText.includes('comprehension ecrite');
        const hasPartie2 = normalizedText.includes('partie 2') ||
          normalizedText.includes('partie2') ||
          normalizedText.includes('expression écrite') ||
          normalizedText.includes('expression ecrite');

        console.log(`📋 Content verification:`);
        console.log(`   - Contains PARTIE 1: ${hasPartie1 ? '✅ YES' : '❌ NO'}`);
        console.log(`   - Contains PARTIE 2: ${hasPartie2 ? '✅ YES' : '❌ NO'}`);

        if (extractionResult.pageCount > 0 && extractedText.length < 100) {
          console.warn(`⚠️ WARNING: PDF has ${extractionResult.pageCount} pages but only ${extractedText.length} characters extracted.`);
        }

        if (!hasPartie1 && hasPartie2) {
          console.warn(`⚠️ WARNING: PARTIE 1 is missing but PARTIE 2 found. Extraction may be incomplete.`);
        }
      } catch (extractionError: any) {
        console.error('❌ PDF extraction failed with pdfExtractor, falling back to pdf-parse:', extractionError.message);
        // Fallback to pdf-parse if pdfExtractor fails
        try {
          const pdfBuffer = await fs.promises.readFile(req.file.path);
          const pdfData = await pdfParse(pdfBuffer);
          extractedText = pdfData.text;
          console.log(`✅ Fallback: Extracted ${extractedText.length} characters using pdf-parse (${pdfData.numpages} pages)`);
        } catch (fallbackError: any) {
          console.error('❌ Both pdfExtractor and pdf-parse failed:', fallbackError.message);
          throw new Error(`PDF extraction failed: ${extractionError.message}`);
        }
      }
    } else if (req.file.mimetype === 'text/plain') {
      console.log('📝 Reading text file...');
      extractedText = await fs.promises.readFile(req.file.path, 'utf-8');
      console.log(`✅ Read ${extractedText.length} characters from text file`);
    } else if (req.file.mimetype.startsWith('audio/')) {
      // Handle audio files: upload to Cloudinary, then transcribe
      console.log('🎤 Processing audio file...');
      try {
        // Import Cloudinary
        const cloudinary = require('cloudinary').v2;
        cloudinary.config({
          cloud_name: process.env.CLOUDINARY_CLOUD_NAME || 'ddhhzeewn',
          api_key: process.env.CLOUDINARY_API_KEY,
          api_secret: process.env.CLOUDINARY_API_SECRET
        });

        // Upload audio to Cloudinary
        const uploadResult = await cloudinary.uploader.upload(req.file.path, {
          resource_type: 'video', // Cloudinary uses 'video' for audio files
          folder: 'simulations/audio',
          use_filename: true,
          unique_filename: true
        });

        console.log('✅ Audio uploaded to Cloudinary:', uploadResult.secure_url);

        // Transcribe audio using SpeechService
        const { SpeechService } = await import('@domain/use-cases/SpeechService');
        const audioBuffer = await fs.promises.readFile(req.file.path);
        const transcriptionResult = await SpeechService.speechToText(audioBuffer);

        extractedText = transcriptionResult.transcription;
        console.log(`✅ Transcribed ${extractedText.length} characters from audio (confidence: ${transcriptionResult.confidence})`);

        // If transcription is empty or too short, try alternative method
        if (!extractedText || extractedText.trim().length < 10) {
          console.warn('⚠️ Transcription too short, trying alternative transcription method...');
          // You could use OpenAI Whisper API or another service here
          // For now, we'll use the audio URL and let AI generate questions based on metadata
          extractedText = `Audio content from ${lessonTitle}. Please generate questions based on the audio transcript.`;
        }
      } catch (audioError: any) {
        console.error('❌ Error processing audio file:', audioError);
        fs.unlinkSync(req.file.path);
        return res.status(500).json({
          success: false,
          error: `Failed to process audio file: ${audioError?.message || 'Unknown error'}`
        });
      }
    } else if (req.file.mimetype === 'application/msword' ||
      req.file.mimetype === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
      // For Word documents, we would need a library like mammoth
      // For now, return an error
      fs.unlinkSync(req.file.path);
      return res.status(400).json({
        success: false,
        error: 'Word document support coming soon. Please use PDF, TXT, or audio files.'
      });
    } else {
      fs.unlinkSync(req.file.path);
      return res.status(400).json({
        success: false,
        error: `Unsupported file type: ${req.file.mimetype}. Supported types: PDF, TXT, audio files (MP3, WAV, etc.)`
      });
    }

    if (!extractedText || extractedText.trim().length === 0) {
      fs.unlinkSync(req.file.path);
      return res.status(400).json({
        success: false,
        error: 'Could not extract text from file. Please ensure the file contains readable content.'
      });
    }

    // Validate question count based on use case
    // For questionnaire page, use the requested count (1-30)
    // For audio simulations, use 80-150
    const isQuestionnaire = questionCount && questionCount <= 30;
    const validQuestionCount = isQuestionnaire
      ? Math.min(Math.max(1, parseInt(questionCount) || 5), 30)
      : Math.min(Math.max(80, parseInt(questionCount) || 80), 150);

    console.log('🤖 Generating questions with AI:', {
      extractedTextLength: extractedText.length,
      questionCount: validQuestionCount,
      difficulty,
      category,
      level,
      isQuestionnaire
    });

    // Generate questions from extracted text using the provided difficulty and category
    const result = await AIService.generateQuestions(
      extractedText,
      lessonTitle,
      courseTitle,
      validQuestionCount,
      ["multiple-choice", "true-false", "short-answer"],
      category || 'GENERAL',
      difficulty || 'medium'
    );

    // Format questions properly for storage in QuestionBank
    // PRESERVE all enhanced features (IRT parameters, distractor quality, validation metadata)
    const formattedQuestions = (result.questions || []).map((q: any, index: number) => ({
      id: `q_${Date.now()}_${index}`,
      question: q.questionText || q.question || q.text || '',
      type: q.type || 'open',
      category: q.category || 'GENERAL',
      level: q.level || 'B1',
      options: q.options || [],
      correctAnswer: q.correctAnswer || '',
      points: q.points || 1,
      keywords: q.keywords || [],
      difficulty: q.difficulty || 5,
      explanation: q.explanation || '',
      passage: q.passage || null, // Include passage field (from question object)
      section: q.section || null, // Section identifier
      // PRESERVE enhanced features for simulation builder
      irtParameters: q.irtParameters, // IRT difficulty, discrimination, guessing parameters
      distractorQuality: q.distractorQuality, // Distractor quality metrics (plausibility, variety)
      validationMetadata: q.validationMetadata, // Content validation scores (relevance, passage relevance)
      minWords: q.minWords, // For Expression Écrite
      maxWords: q.maxWords, // For Expression Écrite
      writingType: q.writingType // For Expression Écrite
    }));

    // Clean up uploaded file
    if (fs.existsSync(req.file.path)) {
      fs.unlinkSync(req.file.path);
    }

    res.json({
      success: true,
      data: {
        questions: formattedQuestions,
        metadata: {
          totalQuestions: formattedQuestions.length,
          categories: [...new Set(formattedQuestions.map((q: any) => q.category))],
          levels: [...new Set(formattedQuestions.map((q: any) => q.level))],
          extractionDate: new Date()
        },
        extractedText: extractedText, // Return full extracted text for AI generation
      }
    });
  } catch (error) {
    // Clean up uploaded file on error
    if (req.file && fs.existsSync(req.file.path)) {
      fs.unlinkSync(req.file.path);
    }
    console.error('❌ Error generating questions from file:', error);
    next(error);
  }
});

/**
 * @route   POST /api/ai/generate-questions-from-media
 * @desc    Generate questions from audio/video for listening comprehension
 * @access  Private (Admin/Manager)
 */
router.post('/generate-questions-from-media', authenticate, authorize(UserRole.ADMIN, UserRole.SENIOR_MANAGER, UserRole.JUNIOR_MANAGER), async (req, res, next) => {
  try {
    const { audioUrl, videoUrl, lessonTitle, courseTitle, level, category, difficulty, questionCount, questionTypes } = req.body;

    if (!audioUrl && !videoUrl) {
      return res.status(400).json({
        success: false,
        error: {
          message: 'Audio URL or Video URL is required'
        }
      });
    }

    if (!lessonTitle || !level || !category) {
      return res.status(400).json({
        success: false,
        error: {
          message: 'Missing required fields: lessonTitle, level, category'
        }
      });
    }

    console.log('🎧 Generating questions from media:', {
      audioUrl: audioUrl ? 'provided' : 'none',
      videoUrl: videoUrl ? 'provided' : 'none',
      lessonTitle,
      courseTitle,
      level,
      category,
      difficulty,
      questionCount
    });

    // Use AIService to generate questions from audio/video
    // The service will handle transcription and question generation
    const result = await AIService.generateQuestions(
      '', // No text content - will use audio/video transcription
      lessonTitle,
      courseTitle || lessonTitle,
      level,
      category,
      difficulty || 'medium',
      questionCount || 5,
      questionTypes || ['multiple-choice', 'true-false'],
      audioUrl || null,
      videoUrl || null
    );

    res.json({
      success: true,
      data: {
        questions: result.questions || [],
        metadata: {
          totalQuestions: result.questions?.length || 0,
          source: audioUrl ? 'audio' : 'video',
          sourceUrl: audioUrl || videoUrl
        }
      }
    });
  } catch (error: any) {
    console.error('❌ Error generating questions from media:', error);
    next(error);
  }
});

/**
 * @route   POST /api/ai/transcription
 * @desc    Generate transcription for video content
 * @access Private
 */
// Transcription endpoint using Deepgram (ASR service, NOT AI)
// This endpoint uses Deepgram package for speech-to-text, similar to YouTube's transcription
// CRITICAL: This endpoint NEVER returns 500 - always returns 200 with transcription (empty if failed)
// NEVER calls next(error) - always sends response directly to avoid global error handler
router.post('/transcription', optionalAuthenticate, async (req: Request, res: Response, next: NextFunction) => {
  // CRITICAL: Never call next(error) - always send response directly to prevent 500 errors
  // Wrap everything in try-catch to catch ALL possible errors

  let responseSent = false;
  const sendResponse = (data: any) => {
    if (!responseSent) {
      responseSent = true;
      res.status(200).json(data);
    }
  };

  try {
    // Authentication is optional - user may or may not be authenticated
    // optionalAuthenticate middleware already handled this

    const { videoUrl, lessonTitle, courseTitle, lessonId } = req.body;

    if (!videoUrl) {
      return sendResponse({
        success: true,
        data: { transcription: '' },
        message: 'Video URL is required'
      });
    }

    console.log('🎤 Generating transcription using Deepgram (ASR service, NOT AI) for:', videoUrl, 'Lesson:', lessonId);

    // Use Deepgram package for transcription (ASR service, similar to YouTube)
    let transcription = { transcription: '' };
    try {
      transcription = await AIService.generateTranscription(videoUrl, lessonTitle, courseTitle, lessonId);
    } catch (serviceError: any) {
      console.error('❌ Error in transcription service:', serviceError?.message || serviceError);
      transcription = { transcription: '' };
    }

    // Always return 200 status - never 500
    return sendResponse({
      success: true,
      data: transcription || { transcription: '' }
    });
  } catch (error: any) {
    // Final safety net: catch ANY error and return 200 (never 500, never call next)
    console.error('❌ Unexpected error in transcription route:', error?.message || error);
    return sendResponse({
      success: true,
      data: { transcription: '' },
      message: 'Transcription service temporarily unavailable'
    });
  }
});

/**
 * @route   POST /api/ai/extract-sujets-from-pdf
 * @desc    Extract sujets (topics) from PDF file
 * @access Private
 */
router.post('/extract-sujets-from-pdf', authenticate, upload.single('file'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.file) {
      return res.status(400).json({
        success: false,
        error: 'No file uploaded'
      });
    }

    let extractedText = '';

    // Extract text from PDF using pdfExtractor (with OCR support)
    if (req.file.mimetype === 'application/pdf') {
      try {
        console.log('📖 Extracting text from PDF using pdfExtractor (with OCR support)...');
        const extractionResult = await extractTextFromPDF(req.file.path);
        extractedText = extractionResult.text;
        console.log(`✅ Extracted ${extractedText.length} characters from PDF (${extractionResult.pageCount} pages)`);
        console.log(`   Extraction method: ${extractionResult.extractionMethod}`);
      } catch (extractionError: any) {
        console.error('❌ PDF extraction failed with pdfExtractor, falling back to pdf-parse:', extractionError.message);
        // Fallback to pdf-parse if pdfExtractor fails
        try {
          const pdfBuffer = await fs.promises.readFile(req.file.path);
          const pdfData = await pdfParse(pdfBuffer);
          extractedText = pdfData.text;
          console.log(`✅ Fallback: Extracted ${extractedText.length} characters using pdf-parse (${pdfData.numpages} pages)`);
        } catch (fallbackError: any) {
          console.error('❌ Both pdfExtractor and pdf-parse failed:', fallbackError.message);
          fs.unlinkSync(req.file.path);
          return res.status(400).json({
            success: false,
            error: `PDF extraction failed: ${extractionError.message}`
          });
        }
      }
    } else {
      fs.unlinkSync(req.file.path);
      return res.status(400).json({
        success: false,
        error: 'Only PDF files are supported'
      });
    }

    if (!extractedText || extractedText.trim().length === 0) {
      fs.unlinkSync(req.file.path);
      return res.status(400).json({
        success: false,
        error: 'Could not extract text from PDF'
      });
    }

    // Extract sujets from text (simple keyword extraction, no AI)
    const sujets = await AIService.extractSujetsFromText(extractedText);

    // Clean up uploaded file
    if (fs.existsSync(req.file.path)) {
      fs.unlinkSync(req.file.path);
    }

    const normalizedText = extractedText.trim();
    const previewLength = 2000;
    res.json({
      success: true,
      data: {
        sujets: sujets || [],
        extractedText: normalizedText,
        extractedTextPreview: normalizedText.length > previewLength
          ? `${normalizedText.substring(0, previewLength)}...`
          : normalizedText
      }
    });
  } catch (error) {
    // Clean up uploaded file on error
    if (req.file && fs.existsSync(req.file.path)) {
      fs.unlinkSync(req.file.path);
    }
    console.error('❌ Error extracting sujets from PDF:', error);
    next(error);
  }
});

/**
 * @route   POST /api/ai/extract-audio-content
 * @desc    Extract content from audio file
 * @access Private
 */
router.post('/extract-audio-content', authenticate, upload.single('audio'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.file) {
      return res.status(400).json({
        success: false,
        error: 'No audio file uploaded'
      });
    }

    const { title, description, level, category } = req.body;

    // For audio extraction, we would normally use speech-to-text service
    // For now, we'll generate mock content based on the audio metadata
    const audioContent = {
      title: title || req.file.originalname,
      description: description || 'Extracted from audio',
      level: level || 'B1',
      category: category || 'ORAL',
      duration: 420, // 7 minutes default
      transcription: 'Audio transcription would be generated here using speech-to-text service',
      extractedQuestions: [
        {
          id: '1',
          text: 'What is the main topic discussed?',
          type: 'open',
          difficulty: 'medium'
        },
        {
          id: '2',
          text: 'Can you summarize the key points?',
          type: 'open',
          difficulty: 'medium'
        }
      ]
    };

    // Clean up uploaded file
    if (fs.existsSync(req.file.path)) {
      fs.unlinkSync(req.file.path);
    }

    res.json({
      success: true,
      data: audioContent
    });
  } catch (error) {
    // Clean up uploaded file on error
    if (req.file && fs.existsSync(req.file.path)) {
      fs.unlinkSync(req.file.path);
    }
    console.error('❌ Error extracting audio content:', error);
    next(error);
  }
});

/**
 * @route POST /api/ai/store-questions-in-bank
 * @desc Store questions from a questionnaire/test in the question bank for AI assistant access
 * @access Private (Manager/Admin)
 */
router.post('/store-questions-in-bank', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { testId, testTitle, questions, managerId, level, category } = req.body;

    if (!testId || !questions || !Array.isArray(questions) || questions.length === 0) {
      return res.status(400).json({
        success: false,
        error: { message: 'testId and questions array are required' }
      });
    }

    // Get user from request (set by authenticate middleware)
    const userId = (req as any).user?.id;
    if (!userId) {
      return res.status(401).json({
        success: false,
        error: { message: 'User not authenticated' }
      });
    }

    // Verify user is manager or admin
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { role: true }
    });

    if (!user || !['JUNIOR_MANAGER', 'SENIOR_MANAGER', 'ADMIN'].includes(user.role)) {
      return res.status(403).json({
        success: false,
        error: { message: 'Insufficient permissions. Manager or Admin role required.' }
      });
    }

    // Format questions for storage
    const formattedQuestions = questions.map((q: any, index: number) => ({
      id: q.id || `q_${testId}_${index}`,
      questionText: q.questionText || q.question || q.text || '',
      type: q.type || 'multiple-choice',
      category: normalizeQuestionCategory(q.category || category),
      level: q.level || level || 'B1',
      options: q.options || [],
      correctAnswer: q.correctAnswer !== undefined ? q.correctAnswer : null,
      points: q.points || 1,
      explanation: q.explanation || null,
      passage: q.passage || null,
      section: q.section || null,
      minWords: q.minWords || null,
      maxWords: q.maxWords || null,
      writingType: q.writingType || null
    }));

    // Create or update question bank entry
    const questionBank = await prisma.questionBank.create({
      data: {
        managerId: managerId || userId,
        title: testTitle || `Questions from Test ${testId}`,
        description: `Questions extracted from test/questionnaire: ${testTitle || testId}`,
        pdfUrl: null, // No PDF for questionnaire-generated questions
        extractedQuestions: formattedQuestions,
        level: (level || 'B1') as any,
        category: normalizeQuestionCategory(category || 'GENERAL'),
        isActive: true
      }
    });

    logger.info('Questions stored in question bank', {
      questionBankId: questionBank.id,
      testId,
      questionCount: formattedQuestions.length
    });

    res.json({
      success: true,
      data: {
        questionBankId: questionBank.id,
        questionCount: formattedQuestions.length,
        message: 'Questions stored in question bank successfully'
      }
    });
  } catch (error) {
    logger.error('Error storing questions in question bank:', error);
    next(error);
  }
});

/**
 * @route POST /api/ai/student-feedback
 * @desc Generate short tutor-style feedback for student answers (tests only)
 * @access Private
 */
router.post('/student-feedback', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { questions, level } = req.body;
    if (!questions || !Array.isArray(questions) || questions.length === 0) {
      return res.status(400).json({
        success: false,
        error: { message: 'questions array is required' }
      });
    }

    const feedbacks = await Promise.all(
      questions.map((question: any) => {
        // Determine task type for AI feedback
        let taskType: 'multiple-choice' | 'essay' | 'oral' | 'fill-in-the-blank' = 'multiple-choice'
        const qType = question.type?.toLowerCase() || ''

        // SKIP AI feedback for multiple-choice questions (they are auto-corrected)
        const isMultipleChoice = qType === 'multiple-choice' ||
          qType === 'multiple_choice' ||
          qType === 'mcq' ||
          qType === 'choix-multiple' ||
          qType === 'choix_multiple' ||
          qType === 'qcm' ||
          qType.includes('choice') ||
          qType.includes('choix')

        if (isMultipleChoice) {
          // Return empty feedback for MCQs - they're auto-corrected, no AI needed
          return Promise.resolve({
            questionId: question.id || question.questionId || null,
            feedback: ''
          })
        }

        if (qType === 'essay' || qType === 'writing' || qType.includes('essay') || qType.includes('writing')) {
          taskType = 'essay'
        } else if (qType === 'oral' || qType === 'expression_orale' || qType.includes('oral')) {
          taskType = 'oral'
        } else if (qType === 'fill-in-the-blank' || qType === 'fill_in_the_blank' || qType.includes('blank') || qType === 'complétion' || qType.includes('completion')) {
          taskType = 'fill-in-the-blank'
        } else if (qType === 'short-answer' || qType === 'short_answer' || qType.includes('short')) {
          taskType = 'fill-in-the-blank' // Treat short-answer similar to fill-in-the-blank
        } else if (qType === 'task' || qType.includes('task')) {
          taskType = 'fill-in-the-blank' // Treat task questions as fill-in-the-blank for proper feedback with correct answer
        }

        return AIService.generateStudentTutorFeedback(
          question.id || question.questionId || `q_${Math.random()}`,
          question.questionText || question.question || '',
          question.passage || '',
          question.correctAnswer || '',
          question.userAnswer || '',
          level || question.level || 'B1',
          taskType
        ).then(feedback => ({
          questionId: question.id || question.questionId || null,
          feedback
        }))
      })
    );

    res.json({ success: true, data: feedbacks });
  } catch (error) {
    console.error('❌ Error generating student feedback:', error);
    next(error);
  }
});

export default router;
