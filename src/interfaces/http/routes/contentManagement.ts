import { Router, Request, Response, NextFunction } from 'express';
import multer from 'multer';
import path from 'path';
import { ContentManagementService } from '@domain/use-cases/ContentManagementService';
import { authenticate, requireAdmin, requireSeniorManager, optionalAuthenticate } from '@interfaces/http/middleware/auth';
import { logger } from '@shared/utils/logger';
import { ValidationError } from '@shared/utils/errors';
import { prisma } from '@/lib/prisma';
import { SubscriptionTier } from '@prisma/client';
import { CloudinaryService } from '@domain/use-cases/CloudinaryService';

const router = Router();

// Configure multer for file uploads
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, 'uploads/content/');
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    cb(null, file.fieldname + '-' + uniqueSuffix + path.extname(file.originalname));
  }
});

const upload = multer({
  storage,
  limits: {
    fileSize: 10 * 1024 * 1024 * 1024, // 10GB limit for large files and poor internet connections
  },
  fileFilter: (req, file, cb) => {
    const allowedTypes = [
      'text/plain',
      'application/pdf',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.ms-powerpoint',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      'video/mp4',
      'video/avi',
      'video/mov',
      'audio/mp3',
      'audio/wav',
      'audio/m4a',
      'image/jpeg',
      'image/png',
      'image/gif'
    ];

    if (allowedTypes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new ValidationError('Invalid file type'));
    }
  }
});

/**
 * @route POST /api/content/upload
 * @desc Upload and process content with AI analysis
 * @access Private (Admin, Senior Manager, Junior Manager)
 */
router.post('/upload',
  authenticate,
  upload.single('file'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const {
        title,
        description,
        level,
        category,
        subscriptionTier,
        availableLevels, // ✅ NEW: Multiple levels support
        availableTiers, // ✅ NEW: Multiple tiers support
        language,
        contentType,
        tags,
        duration,
        maxScore,
        passingScore
      } = req.body;

      // Validate required fields
      if (!title || !description || !level || !category || !subscriptionTier || !contentType) {
        return res.status(400).json({
          success: false,
          message: 'Missing required fields'
        });
      }

      const uploadData = {
        title,
        description,
        level,
        category,
        subscriptionTier,
        availableLevels: availableLevels ? JSON.parse(availableLevels) : undefined, // ✅ NEW: Parse multiple levels
        availableTiers: availableTiers ? JSON.parse(availableTiers) : undefined, // ✅ NEW: Parse multiple tiers
        language: language || 'fr',
        contentType,
        file: req.file,
        tags: tags ? JSON.parse(tags) : [],
        duration: duration ? parseInt(duration) : undefined,
        maxScore: maxScore ? parseInt(maxScore) : undefined,
        passingScore: passingScore ? parseInt(passingScore) : undefined
      };

      const result = await ContentManagementService.uploadContent(
        uploadData,
        req.user!.id,
        req.user!.role
      );

      res.json({
        success: true,
        data: result
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * @route POST /api/content-management/upload-bulk
 * @desc Upload multiple videos as lessons in a single course
 * @access Private (Admin, Senior Manager, Junior Manager)
 */
const uploadBulk = multer({
  storage,
  limits: {
    fileSize: 10 * 1024 * 1024 * 1024, // 10GB per file
    files: 20 // Maximum 20 files
  },
  fileFilter: (req, file, cb) => {
    const allowedTypes = [
      'video/mp4',
      'video/avi',
      'video/mov',
      'video/webm'
    ];

    if (allowedTypes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new ValidationError('Invalid file type. Only video files are allowed.'));
    }
  }
});

router.post('/upload-bulk',
  authenticate,
  uploadBulk.array('files', 20),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const {
        title,
        description,
        level,
        category,
        subscriptionTier,
        availableLevels,
        availableTiers,
        tags
      } = req.body;

      // Validate required fields
      if (!title || !description || !level || !category || !subscriptionTier) {
        return res.status(400).json({
          success: false,
          message: 'Missing required fields: title, description, level, category, subscriptionTier'
        });
      }

      if (!req.files || (req.files as Express.Multer.File[]).length === 0) {
        return res.status(400).json({
          success: false,
          message: 'At least one file is required'
        });
      }

      const files = req.files as Express.Multer.File[];
      const parsedAvailableLevels = availableLevels ? JSON.parse(availableLevels) : [level];
      const parsedAvailableTiers = availableTiers ? JSON.parse(availableTiers) : [subscriptionTier];

      const result = await ContentManagementService.uploadBulkCourseContent(
        title,
        description,
        level,
        category,
        subscriptionTier,
        parsedAvailableLevels,
        parsedAvailableTiers,
        files.map(f => ({
          path: f.path,
          mimetype: f.mimetype,
          originalname: f.originalname
        })),
        req.user!.id,
        req.user!.role,
        tags ? JSON.parse(tags) : []
      );

      res.json({
        success: true,
        data: result,
        message: `Course created successfully with ${result.lessons} lessons`
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * @route GET /api/content-management/test-cloudinary
 * @desc Test Cloudinary configuration
 * @access Private (Admin, Senior Manager)
 */
router.get('/test-cloudinary',
  authenticate,
  async (req: Request, res: Response) => {
    try {
      const { CloudinaryService } = await import('@domain/use-cases/CloudinaryService');
      
      // Check if Cloudinary is configured
      if (!CloudinaryService.isConfigured()) {
        return res.status(400).json({
          success: false,
          error: {
            message: 'Cloudinary is not configured. Please set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET in your .env file.',
            code: 'CLOUDINARY_NOT_CONFIGURED'
          }
        });
      }

      // Test connection
      const connectionTest = await CloudinaryService.testConnection();
      
      if (connectionTest) {
        return res.json({
          success: true,
          message: 'Cloudinary connection test successful',
          data: {
            cloudName: process.env.CLOUDINARY_CLOUD_NAME || 'parsed from CLOUDINARY_URL',
            configured: true,
            connectionTest: true
          }
        });
      } else {
        return res.status(500).json({
          success: false,
          error: {
            message: 'Cloudinary connection test failed. Please check your credentials.',
            code: 'CLOUDINARY_CONNECTION_FAILED'
          }
        });
      }
    } catch (error) {
      logger.error('Cloudinary test failed:', error);
      return res.status(500).json({
        success: false,
        error: {
          message: error instanceof Error ? error.message : 'Cloudinary test failed',
          code: 'CLOUDINARY_TEST_ERROR'
        }
      });
    }
  }
);

/**
 * @route GET /api/content-management/cloudinary/courses
 * @desc  List Cloudinary-backed course media (video/note) by folder
 * @access Public (optional auth)
 */
router.get('/cloudinary/courses', optionalAuthenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const limit = Math.min(parseInt((req.query.limit as string) || '50'), 200);

    // These match ContentManagementService.uploadContent() folder convention:
    // tcf-tef-platform/content/{note|video}
    const [videos, notes] = await Promise.all([
      CloudinaryService.listFolderResources({
        prefix: 'tcf-tef-platform/content/video',
        resourceType: 'video',
        maxResults: limit
      }),
      CloudinaryService.listFolderResources({
        prefix: 'tcf-tef-platform/content/note',
        resourceType: 'raw',
        maxResults: limit
      })
    ]);

    const items = [...videos.resources, ...notes.resources]
      .sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''))
      .slice(0, limit)
      .map((r) => {
        const name = r.public_id.split('/').pop() || r.public_id;
        const tags = r.tags || [];
        // tags are set on upload: [contentType, level, category]
        const level = tags.find(t => /^[ABC][12]$/.test(String(t))) || undefined;
        const category = tags.find(t => ['GRAMMAR','LISTENING','READING','VOCABULARY','WRITING','ORAL','TCF_TEF','TEST','CORRIGER_TCF'].includes(String(t))) || undefined;

        // Prefer a Cloudinary thumbnail if it's a video
        const thumbnailUrl = r.resource_type === 'video'
          ? CloudinaryService.getVideoThumbnailUrl(r.public_id)
          : undefined;

        return {
          id: r.public_id,
          title: name.replace(/[-_]/g, ' '),
          description: '',
          level,
          category,
          contentType: r.resource_type === 'video' ? 'VIDEO' : 'NOTE',
          fileUrl: r.secure_url,
          thumbnail: thumbnailUrl,
          tags,
          createdAt: r.created_at
        };
      });

    res.json({ success: true, data: items });
  } catch (error) {
    next(error);
  }
});

/**
 * @route GET /api/content-management/cloudinary/tests
 * @desc  List Cloudinary-backed tests/corrections by folder
 * @access Public (optional auth)
 */
router.get('/cloudinary/tests', optionalAuthenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const limit = Math.min(parseInt((req.query.limit as string) || '50'), 200);

    const [tests, corrections] = await Promise.all([
      CloudinaryService.listFolderResources({
        prefix: 'tcf-tef-platform/content/test',
        resourceType: 'raw',
        maxResults: limit
      }),
      CloudinaryService.listFolderResources({
        prefix: 'tcf-tef-platform/content/corriger_tcf',
        resourceType: 'raw',
        maxResults: limit
      })
    ]);

    const items = [...tests.resources, ...corrections.resources]
      .sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''))
      .slice(0, limit)
      .map((r) => {
        const name = r.public_id.split('/').pop() || r.public_id;
        const tags = r.tags || [];
        const level = tags.find(t => /^[ABC][12]$/.test(String(t))) || undefined;
        const category = tags.find(t => ['GRAMMAR','LISTENING','READING','VOCABULARY','WRITING','ORAL','TCF_TEF','TEST','CORRIGER_TCF'].includes(String(t))) || undefined;

        return {
          id: r.public_id,
          title: name.replace(/[-_]/g, ' '),
          description: '',
          level,
          category,
          contentType: r.public_id.includes('/corriger_tcf') ? 'CORRIGER_TCF' : 'TEST',
          fileUrl: r.secure_url,
          tags,
          createdAt: r.created_at
        };
      });

    res.json({ success: true, data: items });
  } catch (error) {
    next(error);
  }
});

/**
 * @route GET /api/content/courses
 * @desc Get content for student course pages
 * @access Public
 */
router.get('/courses', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const {
      level,
      category,
      subscriptionTier,
      search,
      page = '1',
      limit = '20'
    } = req.query;

    const result = await ContentManagementService.getContentForCourses(
      level as any,
      category as any,
      subscriptionTier as any,
      search as string,
      parseInt(page as string),
      parseInt(limit as string)
    );

    res.json({
      success: true,
      data: result
    });
  } catch (error) {
    next(error);
  }
});

/**
 * @route GET /api/content/tests
 * @desc Get content for student test pages (includes TCF/TEF simulations)
 * @access Public (with optional authentication for subscription filtering)
 */
router.get('/tests', optionalAuthenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const {
      level,
      type,
      category,
      subscriptionTier,
      search,
      page = '1',
      limit = '20'
    } = req.query;

    // Get user subscription tier if authenticated
    let userSubscriptionTier: SubscriptionTier | undefined = subscriptionTier as SubscriptionTier | undefined;
    
    if (!userSubscriptionTier && req.user?.userId) {
      const user = await prisma.user.findUnique({
        where: { id: req.user.userId },
        select: { subscriptionTier: true }
      });
      userSubscriptionTier = user?.subscriptionTier || SubscriptionTier.FREE;
    } else if (!userSubscriptionTier) {
      // Not authenticated - default to FREE
      userSubscriptionTier = SubscriptionTier.FREE;
    }

    const result = await ContentManagementService.getContentForTests(
      level as any,
      category as string,
      userSubscriptionTier,
      search as string,
      parseInt(page as string),
      parseInt(limit as string)
    );

    res.json({
      success: true,
      data: result
    });
  } catch (error) {
    next(error);
  }
});

/**
 * @route GET /api/content/simulations
 * @desc Get simulations for student simulation pages
 * @access Public
 */
router.get('/simulations', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const {
      level,
      type,
      subscriptionTier,
      search,
      page = '1',
      limit = '20'
    } = req.query;

    const result = await ContentManagementService.getContentForTests(
      level as any,
      'SIMULATION',
      subscriptionTier as any,
      search as string,
      parseInt(page as string),
      parseInt(limit as string)
    );

    res.json({
      success: true,
      data: result
    });
  } catch (error) {
    next(error);
  }
});

/**
 * @route GET /api/content/management
 * @desc Get content for admin/manager content pages
 * @access Private (Admin, Senior Manager, Junior Manager)
 */
router.get('/management',
  authenticate,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      console.log('🔍 Content Management Request:', {
        userRole: req.user!.role,
        userId: req.user!.id,
        query: req.query
      });

      const {
        contentType,
        page = '1',
        limit = '20'
      } = req.query;

      const result = await ContentManagementService.getContentForManagement(
        req.user!.role,
        req.user!.id,
        contentType as string,
        parseInt(page as string),
        parseInt(limit as string)
      );

      console.log('✅ Content Management Response:', {
        contentCount: result.content.length,
        total: result.total
      });

      res.json({
        success: true,
        data: result
      });
    } catch (error) {
      console.error('❌ Content Management Error:', error);
      next(error);
    }
  }
);

/**
 * @route PUT /api/content/:id/publish
 * @desc Publish content
 * @access Private (Admin, Senior Manager)
 */
router.put('/:id/publish',
  authenticate,
  requireSeniorManager,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const { contentType } = req.body;

      if (!contentType) {
        return res.status(400).json({
          success: false,
          message: 'Content type is required'
        });
      }

      const result = await ContentManagementService.publishContent(
        id,
        contentType,
        req.user!.id,
        req.user!.role
      );

      res.json({
        success: true,
        data: result
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * @route DELETE /api/content/:id
 * @desc Delete content
 * @access Private (Admin, Senior Manager, Junior Manager - own content only)
 */
router.delete('/:id',
  authenticate,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const { contentType } = req.body;

      if (!contentType) {
        return res.status(400).json({
          success: false,
          message: 'Content type is required'
        });
      }

      await ContentManagementService.deleteContent(
        id,
        contentType,
        req.user!.id,
        req.user!.role
      );

      res.json({
        success: true,
        message: 'Content deleted successfully'
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * @route GET /api/content/corriger-tcf
 * @desc Get TCF correction content for student corriger pages
 * @access Public
 */
router.get('/corriger-tcf', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const {
      level,
      subscriptionTier,
      search,
      page = '1',
      limit = '20'
    } = req.query;

    const result = await ContentManagementService.getContentForTests(
      level as any,
      'CORRIGER_TCF',
      subscriptionTier as any,
      search as string,
      parseInt(page as string),
      parseInt(limit as string)
    );

    res.json({
      success: true,
      data: result
    });
  } catch (error) {
    next(error);
  }
});

/**
 * @route PUT /api/content/:id/levels-subscriptions
 * @desc Update course levels and subscriptions
 * @access Private (Admin, Senior Manager, Junior Manager)
 */
router.put('/:id/levels-subscriptions',
  authenticate,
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

      const result = await ContentManagementService.updateCourseLevelsAndSubscriptions(
        id,
        levels,
        subscriptions,
        req.user!.id,
        req.user!.role
      );

      res.json({
        success: true,
        data: result
      });
    } catch (error) {
      next(error);
    }
  }
);

export default router;
