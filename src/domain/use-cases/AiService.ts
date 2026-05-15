import { logger } from '@shared/utils/logger'
import { prisma } from '@infrastructure/prisma/connection'
import { cacheService } from './CacheService'
import { pusherService } from './PusherService'
import { sanitizePrompt } from '@shared/utils/inputSanitizer'
// Use Mistral AI for all question generation (questionnaire page)
const mistralApiManager = require('@shared/utils/mistralApiManager').default || require('@shared/utils/mistralApiManager')
// Import AssemblyAI at top level to avoid runtime import issues
const { AssemblyAI } = require('assemblyai')

export class AIService {
  /**
   * Sanitize content by removing PDF structure elements and metadata
   */
  private static sanitizeContent(content: string): string {
    if (!content) return '';

    let sanitized = content.trim();

    // Remove common PDF structure elements
    sanitized = sanitized
      // Remove page numbers and headers
      .replace(/\b(Page\s+\d+|PAGE\s+\d+)\b/gi, '')
      // Clean up section headers that are just labels
      .replace(/^(PARTIE\s*\d*[:]?\s*[A-Z\sÉÉCRITE]+)$/gmi, '')
      .replace(/^(SECTION\s*\d*[:]?\s*[A-Z\s]+)$/gmi, '')
      // Remove standalone metadata-like strings
      .replace(/^(Question\s+\d+[:]?)$/gmi, '')
      // Clean excessive whitespace
      .replace(/\n{3,}/g, '\n\n')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();

    return sanitized;
  }

  /**
   * Sanitize titles to prevent them from polluting prompts
   */
  private static sanitizeTitle(title: string): string {
    if (!title) return '';

    // If title looks like a generic placeholder or question template, replace it
    const genericPatterns = [
      /^Question\s+\d+[:]/i,
      /^Expression\s+Écrite$/i,
      /^Compréhension\s+(Écrite|Orale)$/i,
      /^courriel\/message$/i,
      /^Tâche\s+\d+[:]/i
    ];

    for (const pattern of genericPatterns) {
      if (pattern.test(title)) {
        return 'Document'; // Neutral replacement
      }
    }

    return title.trim();
  }

  /**
   * Extract existing questions from content
   */
  private static extractExistingQuestions(content: string): string[] {
    const questions: string[] = [];

    // Patterns to identify questions in the content
    const questionPatterns = [
      /Question\s+\d+\s*[:]\s*([^?]+[?])/gi,
      /(Quelle\s+est[^?]+[?])/gi,
      /(Quel\s+est[^?]+[?])/gi,
      /(Comment[^?]+[?])/gi,
      /(Pourquoi[^?]+[?])/gi,
      /(Quand[^?]+[?])/gi,
      /(Où[^?]+[?])/gi,
      /(Qui[^?]+[?])/gi
    ];

    for (const pattern of questionPatterns) {
      const matches = content.match(pattern);
      if (matches) {
        questions.push(...matches.map(q => q.trim()));
      }
    }

    return questions.slice(0, 20); // Limit to 20 questions
  }

  /**
   * Attempt to extract structured questions already present in the document (e.g., official QCM + tasks).
   */
  private static extractDocumentProvidedQuestions(
    content: string,
    {
      limit,
      questionTypes,
      category,
      minWords,
      maxWords,
      writingType
    }: {
      limit: number;
      questionTypes: string[];
      category?: string;
      minWords?: number;
      maxWords?: number;
      writingType?: string;
    }
  ): any[] {
    const normalizedTypes = questionTypes?.length ? questionTypes : ['multiple-choice'];
    const needMcq = normalizedTypes.includes('multiple-choice');
    const needEssay = normalizedTypes.includes('essay') || category === 'expression_ecrite';
    const collected: any[] = [];

    if (needMcq) {
      const mcqBlocks = this.parseDocumentMcqBlocks(content);
      const filteredMcqs = category === 'vocabulary'
        ? mcqBlocks.filter(q => q.categoryHint === 'vocabulary')
        : category === 'grammar'
          ? mcqBlocks.filter(q => q.categoryHint !== 'vocabulary')
          : mcqBlocks;
      collected.push(...filteredMcqs);
    }

    if (needEssay) {
      const essayBlocks = this.parseDocumentWritingBlocks(content, minWords, maxWords, writingType);
      collected.push(...essayBlocks);
    }

    return collected.slice(0, limit);
  }

  /**
   * Parse MCQ blocks that already exist inside the PDF content.
   */
  private static parseDocumentMcqBlocks(content: string): any[] {
    const results: any[] = [];

    // Improved PARTIE 1 detection - handles variations
    const part1Patterns = [
      /PARTIE\s*1[\s\S]*?(?=PARTIE\s*2|$)/i,
      /COMPRÉHENSION\s*ÉCRITE[\s\S]*?(?=EXPRESSION\s*ÉCRITE|PARTIE\s*2|$)/i,
      /COMPREHENSION\s*ECRITE[\s\S]*?(?=EXPRESSION\s*ECRITE|PARTIE\s*2|$)/i
    ];

    let source = content;
    for (const pattern of part1Patterns) {
      const match = content.match(pattern);
      if (match) {
        source = match[0];
        break;
      }
    }

    const normalizedSource = source.toLowerCase();

    // Better section detection - look for vocabulary section markers
    const vocabPatterns = [
      /questions?\s+de\s+vocabulaire/i,
      /vocabulaire\s+lié/i,
      /vocabulaire\s+du\s+contexte/i
    ];

    let vocabHeadingIdx = -1;
    for (const pattern of vocabPatterns) {
      const match = normalizedSource.search(pattern);
      if (match !== -1) {
        vocabHeadingIdx = match;
        break;
      }
    }

    // Improved question block regex - handles various formats
    const blockRegex = /(Question\s+\d+[^\n]*)([\s\S]*?)(?=(\n\s*Question\s+\d+)|(\n\s*PARTIE\s*2)|(\n\s*EXPRESSION)|(\n\s*TÂCHE)|$)/gi;
    let match: RegExpExecArray | null;

    while ((match = blockRegex.exec(source)) !== null) {
      const blockStart = match.index ?? 0;
      const rawBlock = `${match[1]}${match[2] || ''}`.trim();
      if (!rawBlock) continue;

      const blockLines = rawBlock
        .split('\n')
        .map(line => line.trim())
        .filter(line => line.length > 0);

      if (blockLines.length === 0) continue;

      let firstLine = blockLines[0];
      firstLine = firstLine.replace(/\s{2,}/g, ' ');
      const questionLines: string[] = [];
      questionLines.push(firstLine.replace(/^Question\s+\d+\s*[:\-]?/i, '').trim());

      let cursor = 1;
      // Improved option regex - handles A), A., A-, etc.
      const optionRegex = /^([A-D])[)\.\-]\s*(.+)$/i;
      while (cursor < blockLines.length && !optionRegex.test(blockLines[cursor]) && !/^Explication/i.test(blockLines[cursor])) {
        questionLines.push(blockLines[cursor]);
        cursor++;
      }

      const options: string[] = [];
      let correctAnswerIndex = 0;
      let optionCursor = cursor;
      while (optionCursor < blockLines.length) {
        const line = blockLines[optionCursor];
        const optionMatch = line.match(optionRegex);
        if (!optionMatch) break;
        const letter = optionMatch[1].toUpperCase();
        let optionText = optionMatch[2]?.trim() || '';

        // IMPROVED: Better ✓ mark detection and preservation
        const hasCheckmark = /✓|✔|✅|correct|exacte?/i.test(optionText);

        // Preserve ✓ in option text for display (will be used in results page)
        // But also track correct answer index
        const originalOptionText = optionText;
        optionText = optionText.replace(/✓|✔|✅/g, '').replace(/\b(Correct|Exacte?)\b/gi, '').trim();

        // Include ✓ in option if it was there (for results display)
        const displayOption = hasCheckmark ? `${letter}) ${optionText} ✓` : `${letter}) ${optionText}`;
        options.push(displayOption);

        if (hasCheckmark) {
          correctAnswerIndex = options.length - 1;
        }
        optionCursor++;
      }

      const explanationLines = blockLines.slice(optionCursor).filter(line => !/^Question\s+\d+/i.test(line));
      const explanation = explanationLines.join(' ').trim();

      const questionText = questionLines.join(' ').replace(/\s{2,}/g, ' ').trim();
      if (!questionText || options.length === 0) continue;

      // Improved section tagging
      const categoryHint = vocabHeadingIdx !== -1 && blockStart >= vocabHeadingIdx ? 'vocabulary' : 'grammar';
      const section = categoryHint === 'vocabulary'
        ? 'Questions de vocabulaire liées au contexte'
        : 'PARTIE 1 : COMPRÉHENSION ÉCRITE (QCM)';

      results.push({
        section,
        questionText,
        type: 'multiple-choice',
        options,
        correctAnswer: Math.min(correctAnswerIndex, options.length - 1),
        explanation: explanation || 'Réponse basée sur le document fourni.',
        passage: null,
        points: 1,
        category: categoryHint === 'vocabulary' ? 'VOCABULARY' : 'GRAMMAR',
        level: 'B1',
        categoryHint
      });
    }

    return results;
  }

  /**
   * Parse writing task blocks already present in the document (Tâche 1, Tâche 2, etc.).
   */
  private static parseDocumentWritingBlocks(
    content: string,
    overrideMinWords?: number,
    overrideMaxWords?: number,
    overrideWritingType?: string
  ): any[] {
    const results: any[] = [];
    const part2Match = content.match(/PARTIE\s*2[\s\S]*/i);
    if (!part2Match) return results;

    const part2Text = part2Match[0];
    const taskRegex = /(T[ÂA]CHE\s*\d+[\s\S]*?)(?=(T[ÂA]CHE\s*\d+|$))/gi;
    const blocks: string[] = [];
    let match: RegExpExecArray | null;

    while ((match = taskRegex.exec(part2Text)) !== null) {
      blocks.push(match[1]);
    }

    if (blocks.length === 0) {
      blocks.push(part2Text);
    }

    for (const block of blocks) {
      const lines = block
        .split('\n')
        .map(line => line.trim())
        .filter(line => line.length > 0);
      if (lines.length === 0) continue;

      const title = lines[0];
      const details = lines.slice(1).join('\n');
      if (!title || !details) continue;

      const wordRangeMatch = block.match(/(\d+)\s*[-–]\s*(\d+)\s*mots/i);
      const inferredMinWords = overrideMinWords ?? (wordRangeMatch ? parseInt(wordRangeMatch[1], 10) : 150);
      const inferredMaxWords = overrideMaxWords ?? (wordRangeMatch ? parseInt(wordRangeMatch[2], 10) : 300);
      const inferredType = overrideWritingType || this.detectWritingTypeFromText(block);

      // FIX: Separate title from questionText - title should be in section, questionText should be the task description
      const taskDescription = details.split('\n').slice(0, 3).join(' ').trim() || details.substring(0, 200).trim();

      results.push({
        section: `PARTIE 2 : EXPRESSION ÉCRITE - ${title}`, // Title goes in section
        questionText: taskDescription, // Only the task description, not the title
        type: 'essay',
        options: [],
        correctAnswer: '',
        explanation: 'Structurez votre production (introduction, développement, conclusion) et respectez les consignes.',
        passage: details, // Full details in passage
        minWords: inferredMinWords,
        maxWords: inferredMaxWords,
        writingType: inferredType,
        points: 10,
        category: 'WRITING',
        level: 'B1',
        categoryHint: 'writing'
      });
    }

    return results;
  }

  /**
   * Simple heuristic to infer writing type from a block of instructions.
   */
  private static detectWritingTypeFromText(text: string): string {
    const normalized = text.toLowerCase();
    if (normalized.includes('courriel') || normalized.includes('mail') || normalized.includes('lettre')) {
      return 'letter';
    }
    if (normalized.includes('article')) {
      return 'article';
    }
    if (normalized.includes('synthèse') || normalized.includes('opinion') || normalized.includes('essai')) {
      return 'essay';
    }
    return 'essay';
  }

  /**
   * Validate that generated questions actually reference the content
   */
  private static validateQuestions(questions: any[], content: string, lessonTitle: string, courseTitle: string): { valid: boolean; issues: string[] } {
    const issues: string[] = [];

    if (!questions || questions.length === 0) {
      return { valid: false, issues: ['No questions provided'] };
    }

    if (!content || content.trim().length === 0) {
      return { valid: false, issues: ['No content provided for validation'] };
    }

    const contentLower = content.toLowerCase();
    const titleLower = (lessonTitle || '').toLowerCase();
    const courseTitleLower = (courseTitle || '').toLowerCase();

    // TCF/TEF-specific validation
    for (let i = 0; i < questions.length; i++) {
      const q = questions[i];

      // Check if question text exists
      if (!q.questionText || q.questionText.trim().length === 0) {
        issues.push(`Question ${i + 1}: Missing question text`);
        continue;
      }

      const questionTextLower = q.questionText.toLowerCase();

      // CRITICAL: Reject questions that contain the title
      if (titleLower && questionTextLower.includes(titleLower) && titleLower.length > 3) {
        issues.push(`Question ${i + 1}: Contains lesson title "${lessonTitle}" - REJECTED`);
        continue;
      }

      if (courseTitleLower && questionTextLower.includes(courseTitleLower) && courseTitleLower.length > 3) {
        issues.push(`Question ${i + 1}: Contains course title "${courseTitle}" - REJECTED`);
        continue;
      }

      // TCF/TEF Format Validation
      if (q.type === 'multiple-choice') {
        // Must have exactly 4 options for TCF/TEF
        if (!q.options || !Array.isArray(q.options) || q.options.length !== 4) {
          issues.push(`Question ${i + 1}: MCQ must have exactly 4 options (TCF/TEF standard)`);
        }

        // Options must be properly formatted
        if (q.options && Array.isArray(q.options)) {
          q.options.forEach((opt: string, optIdx: number) => {
            if (!opt || typeof opt !== 'string' || opt.trim().length === 0) {
              issues.push(`Question ${i + 1}, Option ${optIdx + 1}: Empty or invalid option`);
            }
            // Check for proper format: A), B), C), D)
            if (!/^[A-D]\)/.test(opt.trim())) {
              issues.push(`Question ${i + 1}, Option ${optIdx + 1}: Should start with A), B), C), or D)`);
            }
          });
        }

        // Must have correctAnswer
        if (q.correctAnswer === undefined || q.correctAnswer === null) {
          issues.push(`Question ${i + 1}: Missing correctAnswer for MCQ`);
        }
      }

      // Content Reference Validation - Question must reference document content
      const questionWords = questionTextLower.split(/\s+/).filter(w => w.length > 3);
      const contentWords = contentLower.split(/\s+/).filter(w => w.length > 3);

      // Check if question references content (at least 2 significant words from content)
      const matchingWords = questionWords.filter(w => contentWords.includes(w));
      if (matchingWords.length < 2 && questionTextLower.length > 20) {
        issues.push(`Question ${i + 1}: May not reference document content (only ${matchingWords.length} matching words)`);
      }

      // Reject generic questions
      const genericPatterns = [
        /^quel est/i,
        /^qu'est-ce que/i,
        /^comment s'appelle/i,
        /^où se trouve/i
      ];

      const isGeneric = genericPatterns.some(pattern => pattern.test(q.questionText)) &&
        matchingWords.length < 1;

      if (isGeneric) {
        issues.push(`Question ${i + 1}: Appears to be generic and not content-specific`);
      }

      // Section validation for Compréhension Écrite
      if (q.section && !q.section.includes('PARTIE') && !q.section.includes('Questions de vocabulaire')) {
        issues.push(`Question ${i + 1}: Invalid section format for TCF/TEF`);
      }
    }

    return {
      valid: issues.length === 0,
      issues
    };
  }

  private static prepareContentForPrompt(rawContent: string, previewLimit = 2000) {
    const normalized = (rawContent || '').trim();
    const preview = normalized.length > previewLimit
      ? `${normalized.substring(0, previewLimit)}...`
      : normalized;
    return { preview, full: normalized };
  }
  // Generate personalized greeting message
  static async generateGreeting(firstName: string, lastName: string): Promise<string> {
    try {
      const hour = new Date().getHours()
      let timeOfDay = ''

      if (hour >= 5 && hour < 12) {
        timeOfDay = 'matin'
      } else if (hour >= 12 && hour < 17) {
        timeOfDay = 'après-midi'
      } else if (hour >= 17 && hour < 21) {
        timeOfDay = 'soir'
      } else {
        timeOfDay = 'nuit'
      }

      const greetings = [
        `Bon ${timeOfDay}, ${firstName}! Prêt pour une nouvelle session d'apprentissage?`,
        `Salut ${firstName}! Comment allez-vous aujourd'hui?`,
        `Bonjour ${firstName}! Votre parcours français vous attend.`,
        `Coucou ${firstName}! Prêt à progresser en français?`,
        `Bon ${timeOfDay} ${firstName}! Continuons votre apprentissage.`
      ]

      return greetings[Math.floor(Math.random() * greetings.length)]
    } catch (error) {
      logger.error('Error generating greeting:', error)
      return `Bonjour ${firstName}!`
    }
  } t

  // Generate motivational message
  static async generateMotivation(firstName: string): Promise<string> {
    try {
      const motivationalQuotes = [
        "Chaque mot appris vous rapproche de vos rêves.",
        "Votre persévérance en français porte déjà ses fruits.",
        "Chaque erreur est une opportunité d'apprendre.",
        "Votre accent n'est pas un défaut, c'est votre signature unique.",
        "Aujourd'hui est une nouvelle chance de progresser.",
        "Le français vous ouvre les portes du monde.",
        "Votre détermination inspire les autres.",
        "Chaque session d'étude vous rend plus fort.",
        "Vos efforts d'aujourd'hui sont les succès de demain.",
        "La maîtrise du français est à votre portée."
      ]

      return motivationalQuotes[Math.floor(Math.random() * motivationalQuotes.length)]
    } catch (error) {
      logger.error('Error generating motivation:', error)
      return "Chaque mot appris vous rapproche de vos rêves."
    }
  }

  // Generate weather-based message
  static async generateWeatherMessage(country: string): Promise<string> {
    try {
      const weatherMessages = {
        'Canada': [
          "Il fait frais au Canada aujourd'hui, parfait pour étudier à l'intérieur!",
          "Le temps canadien est idéal pour une session d'étude confortable.",
          "Profitez du temps pour vous concentrer sur votre français."
        ],
        'France': [
          "Le temps en France est magnifique pour apprendre le français!",
          "Quel beau jour pour pratiquer votre français!",
          "Le climat français inspire l'apprentissage."
        ],
        'Belgium': [
          "Le temps belge est parfait pour une session d'étude.",
          "Profitez du temps pour améliorer votre français.",
          "Le climat belge favorise la concentration."
        ],
        'Switzerland': [
          "Le temps suisse est idéal pour apprendre le français.",
          "Profitez de l'air frais pour étudier.",
          "Le climat suisse favorise l'apprentissage."
        ],
        'default': [
          "Bonne journée pour apprendre le français!",
          "Le temps est parfait pour une session d'étude.",
          "Profitez de cette belle journée pour progresser."
        ]
      }

      const messages = weatherMessages[country as keyof typeof weatherMessages] || weatherMessages.default
      return messages[Math.floor(Math.random() * messages.length)]
    } catch (error) {
      logger.error('Error generating weather message:', error)
      return "Bonne journée pour apprendre le français!"
    }
  }

  // Generate personalized study recommendations
  static async generateStudyRecommendations(userId: string): Promise<any[]> {
    try {
      // This would integrate with actual AI service in production
      // For now, return mock recommendations
      return [
        {
          id: 1,
          type: 'test',
          title: 'Test de vocabulaire avancé',
          description: 'Améliorez votre vocabulaire avec des mots complexes',
          difficulty: 'Intermédiaire',
          time: '15 min',
          reward: '50 XP'
        },
        {
          id: 2,
          type: 'course',
          title: 'Grammaire française',
          description: 'Maîtrisez les règles de grammaire essentielles',
          difficulty: 'Débutant',
          time: '20 min',
          reward: '75 XP'
        },
        {
          id: 3,
          type: 'practice',
          title: 'Expression orale',
          description: 'Pratiquez votre prononciation française',
          difficulty: 'Avancé',
          time: '10 min',
          reward: '100 XP'
        }
      ]
    } catch (error) {
      logger.error('Error generating study recommendations:', error)
      return []
    }
  }

  // Generate daily tip
  static async generateDailyTip(): Promise<string> {
    try {
      const tips = [
        "Pratiquez l'expression orale 10 minutes par jour pour améliorer votre fluidité de 40% en 2 semaines.",
        "Écoutez de la musique française pour améliorer votre compréhension orale naturellement.",
        "Lisez un article de journal français chaque jour pour enrichir votre vocabulaire.",
        "Pratiquez avec un partenaire de conversation pour gagner en confiance.",
        "Utilisez des flashcards pour mémoriser efficacement le vocabulaire.",
        "Regardez des films français avec sous-titres pour améliorer votre écoute.",
        "Écrivez un journal en français pour pratiquer l'expression écrite.",
        "Rejoignez des groupes de conversation française pour pratiquer régulièrement."
      ]

      return tips[Math.floor(Math.random() * tips.length)]
    } catch (error) {
      logger.error('Error generating daily tip:', error)
      return "Pratiquez l'expression orale 10 minutes par jour pour améliorer votre fluidité."
    }
  }

  // Generate AI response using Gemini
  static async generateResponse(params: {
    message: string
    systemPrompt: string
    context: {
      userLevel: string
      language: string
      relevantQuestions: any[]
      conversationHistory: any[]
    }
  }): Promise<{ content: string; confidence?: number }> {
    try {
      const { message, systemPrompt, context } = params
      const sanitizedMessage = sanitizePrompt(message);

      // Cache key: combination of sanitized message + systemPrompt (first 200 chars)
      const cacheKeyRaw = `${sanitizedMessage}|${(systemPrompt || '').slice(0, 200)}`;
      const cacheKey = `ai:response:${Buffer.from(cacheKeyRaw).toString('base64').slice(0, 64)}`;
      const cachedResponse = await cacheService.get<string>(cacheKey);
      if (cachedResponse) {
        logger.debug('[CACHE HIT] generateResponse', { keyPrefix: cacheKey.slice(0, 30) });
        return { content: cachedResponse, confidence: 0.9 };
      }

      // Use Mistral AI for AI response - IMPROVED for better quality
      let text = '';
      try {
        text = await mistralApiManager.generateContent(sanitizedMessage, {
          systemPrompt: systemPrompt,
          maxTokens: 300, // Increased for better responses
          temperature: 0.8, // Slightly higher for more natural variation
          model: 'mistral-small-latest' // Free tier friendly model
        });

        // Remove asterisks used for bold formatting
        text = text.replace(/\*\*([^*]+)\*\*/g, '$1') // Remove **bold**
        text = text.replace(/\*([^*]+)\*/g, '$1') // Remove *italic*
        text = text.replace(/\*\*\*/g, '') // Remove triple asterisks
        text = text.replace(/\*\*/g, '') // Remove double asterisks
        text = text.replace(/\*/g, '') // Remove single asterisks
      } catch (mistralError: any) {
        logger.error('Mistral AI failed for chat:', mistralError?.message);
        // No Gemini fallback - throw error
        throw new Error(`Chat AI service unavailable: ${mistralError?.message}`);
      }

      // Cache chat responses for 5 minutes — short enough to stay fresh
      await cacheService.set(cacheKey, text, 300_000);

      return {
        content: text,
        confidence: 0.9
      }
    } catch (error: any) {
      logger.error('Error generating AI response:', {
        message: error?.message,
        status: error?.status || error?.statusCode,
        code: error?.code,
        response: error?.response?.data || error?.response,
        stack: error?.stack
      })

      // Check for specific error types and throw them properly
      const errorMessage = error?.message || error?.toString() || ''

      if (errorMessage.includes('quota') || errorMessage.includes('QUOTA_EXCEEDED') ||
        error?.status === 429 || error?.statusCode === 429 || error?.code === 429) {
        throw new Error("QUOTA_EXCEEDED: Désolé, j'ai atteint ma limite de requêtes pour ce mois. Veuillez réessayer le mois prochain ou contactez le support pour plus d'informations.")
      } else if (errorMessage.includes('API key') || errorMessage.includes('AUTH_ERROR') ||
        error?.status === 400 || error?.statusCode === 400 || error?.status === 403 || error?.statusCode === 403) {
        throw new Error("AUTH_ERROR: Désolé, je rencontre un problème d'authentification avec le service IA. Veuillez contacter le support technique.")
      } else {
        // Re-throw the original error with more context
        throw new Error(`AI_SERVICE_ERROR: ${errorMessage}`)
      }
    }
  }

  /**
   * Generate content using AI (uses Mistral KEY_2 for course page)
   */
  static async generateContent(prompt: string): Promise<string> {
    try {
      const sanitized = sanitizePrompt(prompt);

      // Check cache first — AI responses for identical prompts are expensive
      const cacheKey = `ai:content:${Buffer.from(sanitized).toString('base64').slice(0, 64)}`;
      const cached = await cacheService.get<string>(cacheKey);
      if (cached) {
        logger.debug('[CACHE HIT] generateContent', { keyPrefix: cacheKey.slice(0, 30) });
        return cached;
      }

      const result = await mistralApiManager.generateContent(sanitized, {
        model: 'mistral-small-latest',
        maxTokens: 2000,
        temperature: 0.7,
        useKey2: true // Use KEY_2 for course page content generation
      });

      // Cache for 15 minutes (900_000 ms) — course content is stable
      await cacheService.set(cacheKey, result, 900_000);

      return result;
    } catch (error) {
      logger.error('Error generating AI content:', error)
      throw new Error('Failed to generate AI content')
    }
  }

  // Generate course notes using AI (uses Mistral KEY_2)
  static async generateNotes(content: string, lessonTitle: string, courseTitle: string, transcription?: string): Promise<{ notes: string[] }> {
    // Use transcription if available, otherwise use content
    const sourceContent = transcription || content

    const prompt = `
      Vous êtes un assistant IA spécialisé dans l'éducation du français. 
      Générez des notes de cours structurées et utiles basées sur la transcription suivante:
      
      Cours: ${courseTitle}
      Leçon: ${lessonTitle}
      Transcription: ${sourceContent}
      
      Veuillez générer 5-7 notes clés qui résument les points importants de cette leçon basées sur la transcription.
      Chaque note doit être concise (1-2 phrases) et pédagogique.
      Format de réponse: Liste de notes, une par ligne, sans numérotation.
    `

    // Use COURSEPAGE_API_KEY for notes generation (course page)
    const coursePageApiKey = process.env.COURSEPAGE_API_KEY || process.env.MISTRAL_API_KEY_2
    const response = await mistralApiManager.generateContent(prompt, {
      model: 'mistral-small-latest',
      maxTokens: 2000,
      temperature: 0.7,
      apiKey: coursePageApiKey // Use COURSEPAGE_API_KEY for course page notes
    })

    // Parse the response into an array of notes and remove asterisks
    const notes = response
      .split('\n')
      .map(line => {
        // Remove all asterisks and markdown formatting
        let cleaned = line.trim()
        cleaned = cleaned.replace(/\*\*\*/g, '') // Remove triple asterisks
        cleaned = cleaned.replace(/\*\*/g, '') // Remove double asterisks
        cleaned = cleaned.replace(/\*/g, '') // Remove single asterisks
        cleaned = cleaned.replace(/^[\d\.\-\*]+\s*/, '') // Remove numbering/bullets
        cleaned = cleaned.replace(/^#+\s*/, '') // Remove markdown headers
        return cleaned.trim()
      })
      .filter(line => line.length > 0)
      .slice(0, 7) // Limit to 7 notes

    return { notes }
  }

  // Generate course questions using AI
  static async generateQuestions(
    content: string,
    lessonTitle: string,
    courseTitle: string,
    questionCount: number = 5,
    questionTypes: string[] = ["multiple-choice", "true-false", "short-answer"],
    category?: string,
    difficulty?: string,
    transcription?: string,
    audioUrl?: string | null,
    videoUrl?: string | null,
    minWords?: number,
    maxWords?: number,
    writingType?: string,
    existingQuestions?: string[] // ✅ Add existing questions context
  ): Promise<{ questions: any[] }> {
    const difficultyInstructions = {
      "easy": "Questions simples et directes, vocabulaire basique, concepts fondamentaux",
      "medium": "Questions de niveau intermédiaire, vocabulaire courant, application des règles",
      "hard": "Questions complexes, vocabulaire avancé, analyse et synthèse",
      "expert": "Questions très difficiles, vocabulaire spécialisé, réflexion critique et créative"
    }

    const categoryInstructions = {
      "grammar": "Questions de grammaire française: conjugaisons, accords, syntaxe, temps verbaux. Format TCF/TEF: MCQ avec 4 options, questions de complétion, transformations de phrases.",
      "vocabulary": "Questions de vocabulaire: définitions, synonymes, antonymes, usage contextuel. Format TCF/TEF: MCQ avec 4 options, choix du bon mot dans le contexte, complétion de phrases.",
      "listening": "Questions de compréhension orale: détails, idées principales, contexte, ton",
      "reading": "Questions de compréhension écrite: analyse de texte, inférence, structure. IMPORTANT: Le passage doit être SÉPARÉ de la question.",
      "writing": "Questions d'expression écrite: rédaction, style, cohérence",
      "oral": "Questions d'expression orale: prononciation, fluidité, communication"
    }

    // CRITICAL VALIDATION: Check if document content is properly extracted
    console.log('🔍 AI Generation - Content Analysis:', {
      contentLength: content?.length || 0,
      contentPreview: content?.substring(0, 200) || 'NO CONTENT',
      transcriptionLength: transcription?.length || 0,
      hasValidContent: !!(content && content.trim().length > 100)
    });

    // FAIL FAST: If no meaningful content is available, don't generate questions
    const sourceContent = transcription || content;
    if (!sourceContent || sourceContent.trim().length < 100) {
      console.error('❌ INSUFFICIENT CONTENT FOR QUESTION GENERATION:', {
        contentLength: sourceContent?.length || 0,
        contentPreview: sourceContent?.substring(0, 100) || 'EMPTY'
      });
      throw new Error('Document content is too short or empty. Please ensure the PDF/document contains readable text content before generating questions.');
    }

    // Validate question count
    const validQuestionCount = Math.min(Math.max(1, questionCount), 100); // Minimum 1 question
    if (validQuestionCount !== questionCount) {
      console.log(`⚠️ Question count adjusted from ${questionCount} to ${validQuestionCount}`);
    }

    // Sanitize and prepare content
    const sanitizedContent = this.sanitizeContent(sourceContent.trim());
    const effectiveContent = sanitizedContent || sourceContent.trim();

    // Sanitize titles to prevent pollution
    const sanitizedLessonTitle = this.sanitizeTitle(lessonTitle);
    const sanitizedCourseTitle = this.sanitizeTitle(courseTitle);

    // Extract existing questions from content if any
    const extractedQuestions = this.extractExistingQuestions(effectiveContent);
    const allExistingQuestions = [...(existingQuestions || []), ...extractedQuestions];
    const prefilledQuestions: any[] = [];
    const documentProvidedQuestions = this.extractDocumentProvidedQuestions(sourceContent, {
      limit: validQuestionCount,
      questionTypes,
      category,
      minWords,
      maxWords,
      writingType
    });
    if (documentProvidedQuestions.length > 0) {
      console.log(`📄 Found ${documentProvidedQuestions.length} question(s) embedded in the document (no AI needed for these).`);
      prefilledQuestions.push(...documentProvidedQuestions);
      if (prefilledQuestions.length >= validQuestionCount) {
        console.log('📄 Returning document-provided questions only.');
        return { questions: prefilledQuestions.slice(0, validQuestionCount) };
      }
    }
    const aiQuestionCount = Math.max(0, validQuestionCount - prefilledQuestions.length);
    if (aiQuestionCount === 0) {
      return { questions: prefilledQuestions.slice(0, validQuestionCount) };
    }

    console.log('📝 AI Generation Input:', {
      originalContentLength: content.length,
      sanitizedContentLength: effectiveContent.length,
      contentPreview: effectiveContent.substring(0, 300),
      sanitizedLessonTitle,
      sanitizedCourseTitle,
      questionCount,
      requestedQuestions: validQuestionCount,
      prefilledQuestions: prefilledQuestions.length,
      aiQuestionCount,
      category,
      difficulty,
      hasRealContent: effectiveContent.length > 100,
      extractedQuestionsCount: extractedQuestions.length
    });

    // Special handling for EXPRESSION_ECRITE (WRITING), LISTENING, and READING categories
    const isExpressionEcrite = category === 'expression_ecrite' || category === 'writing' || category === 'WRITING';
    const isListening = category === 'listening';
    const isReading = category === 'reading';

    // CRITICAL: Detect if Expression Écrite is requesting MCQ (grammar/vocab) vs Writing tasks
    // If questionTypes includes "multiple-choice" and NOT "essay", it's MCQ mode
    const isExpressionEcriteMcq = isExpressionEcrite &&
      questionTypes.includes('multiple-choice') &&
      !questionTypes.includes('essay');

    // Get Expression Écrite parameters (defaults if not provided)
    const expressionEcriteMinWords = minWords || 150;
    const expressionEcriteMaxWords = maxWords || 300;
    const expressionEcriteWritingType = writingType || 'essay';

    // Choose appropriate prompt based on category and content type
    let prompt: string;
    if (isExpressionEcriteMcq) {
      // Expression Écrite MCQ mode: Use grammar/vocabulary prompt
      prompt = this.getVocabularyGrammarPrompt(effectiveContent, sanitizedCourseTitle, sanitizedLessonTitle, aiQuestionCount, 'grammar', difficulty || 'medium', questionTypes, allExistingQuestions);
    } else if (isExpressionEcrite) {
      // Expression Écrite Writing mode: Use writing prompt
      prompt = this.getExpressionEcritePrompt(effectiveContent, sanitizedCourseTitle, sanitizedLessonTitle, aiQuestionCount, difficulty, questionTypes, expressionEcriteMinWords, expressionEcriteMaxWords, expressionEcriteWritingType, allExistingQuestions);
    } else if (isListening) {
      prompt = this.getListeningComprehensionPrompt(effectiveContent, sanitizedCourseTitle, sanitizedLessonTitle, aiQuestionCount, difficulty, questionTypes, audioUrl, videoUrl, allExistingQuestions);
    } else if (isReading) {
      prompt = this.getReadingComprehensionPrompt(effectiveContent, sanitizedCourseTitle, sanitizedLessonTitle, aiQuestionCount, difficulty, questionTypes, allExistingQuestions);
    } else if (category === 'grammar' || category === 'vocabulary') {
      // Use specialized prompt for vocabulary/grammar that requires passage separation
      prompt = this.getVocabularyGrammarPrompt(effectiveContent, sanitizedCourseTitle, sanitizedLessonTitle, aiQuestionCount, category, difficulty || 'medium', questionTypes, allExistingQuestions);
    } else {
      prompt = this.getStandardPrompt(effectiveContent, sanitizedCourseTitle, sanitizedLessonTitle, aiQuestionCount, category, difficulty, questionTypes, categoryInstructions, difficultyInstructions, allExistingQuestions);
    }

    try {
      // validQuestionCount is already defined above

      // For large question counts (80+), generate in batches
      let allQuestions: any[] = []
      const batchSize = aiQuestionCount > 50 ? 25 : aiQuestionCount // Generate 25 questions per batch for large counts
      const batches = Math.ceil(aiQuestionCount / batchSize)

      console.log(`🔄 Generating ${aiQuestionCount} questions in ${batches} batch(es) of ${batchSize} questions each`)

      for (let batch = 0; batch < batches; batch++) {
        const currentBatchSize = batch === batches - 1 ? (aiQuestionCount - allQuestions.length) : batchSize

        // Update batch prompt - handle both vocabulary/grammar and standard prompts
        let batchPrompt = prompt;
        if (category === 'grammar' || category === 'vocabulary') {
          batchPrompt = prompt.replace(
            `Créez ${aiQuestionCount} questions BASÉES sur ce passage`,
            `Créez ${currentBatchSize} questions BASÉES sur ce passage (lot ${batch + 1}/${batches})`
          ).replace(
            `Générez EXACTEMENT ${aiQuestionCount} questions avec passage séparé`,
            `Générez EXACTEMENT ${currentBatchSize} questions avec passage séparé (lot ${batch + 1}/${batches})`
          );
        } else {
          batchPrompt = prompt.replace(
            `Générez EXACTEMENT ${aiQuestionCount} questions/SUJETS DÉTAILLÉS`,
            `Générez EXACTEMENT ${currentBatchSize} questions/SUJETS DÉTAILLÉS (lot ${batch + 1}/${batches})`
          ).replace(
            `Vous devez générer ${aiQuestionCount} questions/SUJETS DÉTAILLÉS`,
            `Vous devez générer ${currentBatchSize} questions/SUJETS DÉTAILLÉS pour ce lot (${batch + 1}/${batches})`
          ).replace(
            `Générez EXACTEMENT ${questionCount} questions DÉTAILLÉES et UNIQUES`,
            `Générez EXACTEMENT ${currentBatchSize} questions DÉTAILLÉES et UNIQUES (lot ${batch + 1}/${batches})`
          );
        }

        // Use Mistral AI for question generation (course page - use COURSEPAGE_API_KEY)
        const response = await mistralApiManager.generateContent(batchPrompt, {
          model: 'mistral-small-latest', // Free tier model
          maxTokens: 4000, // Increased for longer question generation
          temperature: 0.7,
          useKey2: true // Use COURSEPAGE_API_KEY for course page questions
        })

        console.log(`🤖 Mistral AI Response (Batch ${batch + 1}/${batches}):`, response.substring(0, 300) + '...')

        // Try to parse JSON response with improved parsing
        try {
          console.log(`🔍 Raw AI Response (Batch ${batch + 1}):`, response.substring(0, 1000))

          // Multiple JSON extraction strategies
          let parsed = null;

          // Strategy 1: Look for complete JSON object with questions
          const jsonMatch = response.match(/\{[\s\S]*?"questions"[\s\S]*?\]/);
          if (jsonMatch) {
            try {
              let jsonStr = jsonMatch[0];
              // Ensure the JSON is complete by finding the closing brace
              const openBraces = (jsonStr.match(/\{/g) || []).length;
              const closeBraces = (jsonStr.match(/\}/g) || []).length;
              if (openBraces > closeBraces) {
                jsonStr += '}'; // Add missing closing brace
              }

              // Clean common JSON issues
              const cleanedJson = jsonStr
                .replace(/,\s*}/g, '}') // Remove trailing commas
                .replace(/,\s*]/g, ']') // Remove trailing commas in arrays
                .replace(/(\w+):/g, '"$1":') // Quote unquoted keys (but be careful with already quoted)
                .replace(/"(\w+)":/g, '"$1":') // Ensure keys are quoted
                .replace(/:\s*([^",\[\{][^,\]\}]*)/g, ':"$1"') // Quote unquoted string values
                .replace(/:"(\d+)"/g, ':$1') // Unquote numbers
                .replace(/:"(true|false)"/g, ':$1') // Unquote booleans
                .replace(/:"null"/g, ':null') // Unquote null

              console.log(`🧹 Cleaned JSON (Batch ${batch + 1}):`, cleanedJson.substring(0, 500));
              parsed = JSON.parse(cleanedJson);
            } catch (cleanError) {
              console.log(`❌ JSON cleaning failed (Batch ${batch + 1}):`, cleanError.message);
            }
          }

          // Strategy 2: Try to parse the entire response as JSON
          if (!parsed) {
            try {
              parsed = JSON.parse(response);
            } catch (fullParseError) {
              console.log(`❌ Full JSON parse failed (Batch ${batch + 1}):`, fullParseError.message);
            }
          }

          // Strategy 3: Extract JSON from markdown code blocks
          if (!parsed) {
            const codeBlockMatch = response.match(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/);
            if (codeBlockMatch) {
              try {
                parsed = JSON.parse(codeBlockMatch[1]);
                console.log(`✅ Extracted JSON from code block (Batch ${batch + 1})`);
              } catch (codeBlockError) {
                console.log(`❌ Code block JSON parse failed (Batch ${batch + 1}):`, codeBlockError.message);
              }
            }
          }

          // Validate and process parsed JSON
          if (parsed && parsed.questions && Array.isArray(parsed.questions) && parsed.questions.length > 0) {
            console.log(`✅ Successfully parsed JSON response (Batch ${batch + 1}): ${parsed.questions.length} questions`);

            // Handle passage field for vocabulary/grammar questions
            const questionsWithPassage = parsed.questions.map((q: any) => {
              // If there's a global passage, use it; otherwise use question-specific passage
              const passage = q.passage || parsed.passage || null;
              return {
                ...q,
                passage: passage // Add passage field to each question
              };
            });

            allQuestions.push(...questionsWithPassage);
            continue; // Move to next batch
          } else {
            console.log(`❌ Invalid JSON structure (Batch ${batch + 1}):`, {
              hasParsed: !!parsed,
              hasQuestions: parsed?.questions ? true : false,
              isArray: Array.isArray(parsed?.questions),
              questionCount: parsed?.questions?.length || 0
            });
          }
        } catch (parseError) {
          console.log(`❌ Failed to parse JSON (Batch ${batch + 1}):`, parseError.message);
        }

        // If we reach this point, the AI response for this batch could not be converted into the required structure
        // Log error but continue to next batch or use fallback
        console.error(`❌ AI response for batch ${batch + 1} could not be parsed. Will use fallback generation if needed.`);
        // Continue to next batch - fallback will be handled after all batches
      }

      // Combine document-provided questions with AI output
      const generatedQuestions = allQuestions.slice(0, aiQuestionCount)
      let finalQuestions = [...prefilledQuestions, ...generatedQuestions].slice(0, validQuestionCount)

      // If we don't have enough questions, try to generate fallback questions from content
      if (finalQuestions.length < validQuestionCount) {
        const needed = validQuestionCount - finalQuestions.length;
        console.log(`⚠️ Only ${finalQuestions.length} questions generated. Attempting to generate ${needed} fallback questions from content...`);

        try {
          // Generate fallback questions based on actual content
          const fallbackQuestions = this.generateContentBasedFallbackQuestions(
            effectiveContent,
            needed,
            questionTypes,
            category || 'GENERAL',
            difficulty || 'medium'
          );

          if (fallbackQuestions.length > 0) {
            finalQuestions.push(...fallbackQuestions);
            console.log(`✅ Generated ${fallbackQuestions.length} fallback questions from content`);
          }
        } catch (fallbackError: any) {
          console.error('❌ Fallback generation also failed:', fallbackError.message);
        }
      }

      // CRITICAL FIXES: Apply quality improvements
      // 1. Remove duplicates (MUST be first to catch all duplicates)
      finalQuestions = this.removeDuplicateQuestions(finalQuestions);

      // 2. Ensure even answer distribution for MCQs (updates correctAnswer index)
      finalQuestions = this.redistributeCorrectAnswers(finalQuestions);

      // 3. CRITICAL FIX: Sync ✓ symbols with correctAnswer index (fixes mismatch bug)
      finalQuestions = this.syncCheckmarksWithCorrectAnswers(finalQuestions);

      // 4. Validate and calibrate difficulty using IRT (applies to ALL categories)
      finalQuestions = this.calibrateDifficulty(finalQuestions, difficulty || 'medium', effectiveContent);

      // 5. Improve distractors using sophisticated generation
      finalQuestions = this.improveDistractors(finalQuestions, effectiveContent);

      // 6. Enhanced content validation
      finalQuestions = this.enhanceContentValidation(finalQuestions, effectiveContent);

      // 6. FINAL CHECK: Ensure ✓ symbol matches correctAnswer index for all MCQs
      finalQuestions = this.syncCheckmarksWithCorrectAnswers(finalQuestions);

      // Validate generated questions
      if (finalQuestions.length > 0) {
        const validation = this.validateQuestions(finalQuestions, effectiveContent, sanitizedLessonTitle, sanitizedCourseTitle);
        if (!validation.valid && validation.issues.length > 0) {
          console.warn(' Question validation issues detected:', validation.issues);
          // Log but don't fail - allow questions through but warn
        }
      }

      if (finalQuestions.length < validQuestionCount) {
        console.warn(`⚠️ Only ${finalQuestions.length}/${validQuestionCount} questions generated. Returning partial set to avoid hard failure.`);
      }

      console.log(`✅ Returning exactly ${finalQuestions.length} questions (requested: ${validQuestionCount})`)
      return { questions: finalQuestions }
    } catch (error: any) {
      console.error('❌ Error generating questions:', {
        message: error.message,
        code: error.code,
        stack: error.stack,
        contentLength: content.length,
        lessonTitle,
        courseTitle,
        questionCount
      });

      // Return whatever we have instead of throwing to avoid 500s on partial success
      return { questions: [] };
    }
  }

  /**
   * Get specialized prompt for Vocabulary and Grammar questions
   * These categories need proper passage separation and TCF/TEF format
   */
  private static getVocabularyGrammarPrompt(
    content: string,
    courseTitle: string,
    lessonTitle: string,
    questionCount: number,
    category: string,
    difficulty: string,
    questionTypes: string[],
    existingQuestions?: string[]
  ): string {
    const { preview, full } = this.prepareContentForPrompt(content);
    const categoryName = category === 'vocabulary' ? 'VOCABULAIRE' : 'GRAMMAIRE';
    const categorySpecific = category === 'vocabulary'
      ? `Questions de vocabulaire français selon le format TCF/TEF:
- MCQ: Choisir le bon mot dans le contexte (4 options)
- Complétion: Compléter une phrase avec le mot approprié
- Synonyme/Antonyme: Identifier les relations entre mots
- Usage contextuel: Choisir le mot qui convient au registre de langue`
      : `Questions de grammaire française selon le format TCF/TEF:
- MCQ: Choisir la bonne forme verbale, accord, syntaxe (4 options)
- Complétion: Compléter avec la bonne conjugaison/accord
- Transformation: Transformer une phrase selon une règle grammaticale
- Identification: Identifier l'erreur grammaticale`;

    return `
Vous êtes un PROFESSEUR EXPERT certifié TCF/TEF avec 10+ ans d'expérience dans la création de questions OFFICIELLES selon les standards TCF/TEF.
Votre mission est de créer des questions PROFESSIONNELLES qui respectent rigoureusement le format et le niveau de difficulté TCF/TEF (A1-C2).
Chaque question doit être alignée avec les standards officiels TCF/TEF et tester véritablement la compréhension du français.

⚠️ INSTRUCTION CRITIQUE - LISEZ D'ABORD:
IGNOREZ complètement les titres "${lessonTitle}" et "${courseTitle}". 
UTILISEZ UNIQUEMENT le contenu du document ci-dessous pour générer les questions.
NE RÉUTILISEZ JAMAIS les titres dans les questions ou les options.

CONTENU DU DOCUMENT (UTILISEZ-LE EN ENTIER - C'EST LA SEULE SOURCE):
<<<DOCUMENT_COMPLET>>>
${full}
<<<FIN_DOCUMENT_COMPLET>>>

IMPORTANT: Le document contient ${content.length} caractères. 
TOUTES les questions DOIVENT être basées sur des détails, phrases, mots, ou concepts 
spécifiques extraits de ce document. Chaque question doit référencer un élément CONCRET du contenu.
Chaque question DOIT référencer un élément SPÉCIFIQUE du document TCF/TEF.
Les questions doivent tester la compréhension du CONTENU, pas des concepts généraux.

MISSION CRITIQUE:
1. ANALYSEZ le document pour identifier:
   - Les règles de grammaire mentionnées ou démontrées
   - Le vocabulaire utilisé dans les tâches et exemples
   - Les structures syntaxiques présentes
   - Les concepts spécifiques expliqués
2. EXTRACTION DU PASSAGE: Identifiez un passage de 50-150 mots qui servira de CONTEXTE
3. GÉNÉRATION: Créez ${questionCount} questions BASÉES sur des éléments CONCRETS du document (QCM + complétions de mots possibles)

RÈGLES ABSOLUES:
- Chaque question doit référencer une phrase, un mot, ou un concept SPÉCIFIQUE du document
- Le passage = texte à lire/comprendre (extrait du document)
- La question = ce qui teste la compréhension/application de ce passage
- Format TCF/TEF strict: 4 options pour MCQ, une seule bonne réponse. Vous pouvez aussi générer des questions de complétion de mots (type "fill-in-the-blank") sans options, avec un énoncé clair et une réponse attendue unique.
- Objectif Expression Écrite : ces QCM et complétions DOIVENT tester GRAMMAIRE + VOCABULAIRE du document (conjugaisons, accords, syntaxe, lexique contextuel). Prioriser les complétions de mots lorsqu'un mot/locution clé est à extraire du passage.
- NE PAS utiliser les titres "${lessonTitle}" ou "${courseTitle}" dans les questions
- NE PAS créer de questions génériques - toutes doivent être liées au contenu réel
- STYLE À RESPECTER:
  - Introduire explicitement "PARTIE 1 : COMPRÉHENSION ÉCRITE (QCM)" pour les premières questions
  - Ajouter ensuite "Questions de vocabulaire liées au contexte" si le texte contient un vocabulaire ciblé
  - Chaque option doit être préfixée par A), B), C), D) comme dans les exemples officiels
  - Éviter toute répétition directe du passage dans l'énoncé: reformulez la question
  - MARQUER LA RÉPONSE CORRECTE: Marquez la réponse correcte avec le symbole ✓ dans le texte de l'option
    Exemple: "B) Des raisons professionnelles urgentes ✓"
${existingQuestions && existingQuestions.length > 0 ? `
- QUESTIONS EXISTANTES À ÉVITER:
${existingQuestions.slice(0, 10).map((q, i) => `${i + 1}. ${q.substring(0, 100)}...`).join('\n')}
` : ''}

${categorySpecific}

NIVEAU: ${difficulty || 'moyen'}
TYPES DE QUESTIONS: ${questionTypes.join(', ')}

${questionTypes.includes('fill-in-the-blank') ? `
⚠️ IMPORTANT POUR LES QUESTIONS DE COMPLÉTION:
- Chaque question fill-in-the-blank DOIT avoir un passage de 50-150 mots extrait du document
- Le passage doit contenir le mot ou l'expression à compléter
- La question doit être formulée de manière à ce que l'étudiant doive lire le passage pour trouver la réponse
- Exemple: "Dans le passage, complétez: 'Il faut ___ pour réussir.'" où le passage contient le mot manquant
- La réponse correcte doit être un mot ou une expression EXACTE du passage
` : ''}

FORMAT DE RÉPONSE JSON (OBLIGATOIRE):
{
  "passage": "Passage de 50-150 mots extrait du contenu (SÉPARÉ des questions) - OBLIGATOIRE pour toutes les questions",
  "questions": [
    {
      "section": "PARTIE 1 : COMPRÉHENSION ÉCRITE (QCM)",
      "passage": "Passage spécifique pour cette question (50-150 mots) - OBLIGATOIRE. Extrait du document contenant l'information nécessaire pour répondre.",
      "questionText": "Question claire et explicite (10-25 mots) qui teste la compréhension d'un élément SPÉCIFIQUE du passage. La question doit être compréhensible SANS répéter le passage.",
      "type": "multiple-choice",
      "options": ["A) Option plausible basée sur le contenu", "B) Option correcte basée sur le passage ✓", "C) Option plausible mais incorrecte", "D) Option plausible mais incorrecte"],
      "correctAnswer": 1,
      "explanation": "Explication DÉTAILLÉE citant la phrase exacte du document et expliquant POURQUOI cette réponse est correcte et pourquoi les autres sont incorrectes.",
      "points": 1,
      "category": "${category.toUpperCase()}",
      "level": "${difficulty || 'B1'}"
    },
    {
      "section": "Questions de complétion de mots",
      "passage": "Passage de 50-150 mots OBLIGATOIRE contenant le mot/expression à compléter. L'étudiant doit lire ce passage pour trouver la réponse.",
      "questionText": "Complétez la phrase suivante en vous référant au passage: '[Phrase avec un trou ___]'. Quel mot ou expression du passage complète correctement cette phrase?",
      "type": "fill-in-the-blank",
      "options": [],
      "correctAnswer": "Le mot ou l'expression EXACTE extrait du passage (respectez la casse et l'orthographe)",
      "explanation": "Citez la phrase EXACTE du document où apparaît le mot attendu et expliquez pourquoi c'est la seule réponse correcte. Indiquez la ligne ou le contexte précis.",
      "points": 1,
      "category": "${category.toUpperCase()}",
      "level": "${difficulty || 'B1'}"
    }
  ]
}

⚠️ CRITIQUE - MARQUAGE DES RÉPONSES ET DISTRIBUTION:
- Dans le tableau "options", marquez la réponse correcte avec le symbole ✓ directement dans le texte
- IMPORTANT: Variez la position de la réponse correcte! Ne mettez PAS toujours le ✓ sur l'option B!
- Distribution cible: ~25% sur A, ~25% sur B, ~25% sur C, ~25% sur D
- Le champ "correctAnswer" doit indiquer l'index (0=A, 1=B, 2=C, 3=D) de l'option avec le ✓

EXEMPLES POUR ${categoryName} (VARIEZ LES RÉPONSES CORRECTES):

PASSAGE (exemple):
"Le musée sera fermé lundi pour travaux. Les visiteurs devront attendre mardi pour la réouverture."

QUESTION 1 (réponse correcte sur A):
"Quand le musée sera-t-il fermé ?"
Options: ["A) Lundi ✓", "B) Mardi", "C) Mercredi", "D) Jeudi"]
CorrectAnswer: 0

QUESTION 2 (réponse correcte sur C):
"Quand le musée rouvrira-t-il ?"
Options: ["A) Lundi", "B) Dimanche", "C) Mardi ✓", "D) Mercredi"]
CorrectAnswer: 2

QUESTION 3 (réponse correcte sur D):
"Pourquoi le musée est-il fermé ?"
Options: ["A) Vacances", "B) Rénovation", "C) Manifestation", "D) Travaux ✓"]
CorrectAnswer: 3

⚠️ NE PAS TOUJOURS METTRE LE ✓ SUR B! Variez entre A, B, C, D de manière équilibrée!

QUESTION (incorrecte - NE PAS FAIRE):
"Le musée sera fermé lundi pour travaux. Les visiteurs devront attendre mardi pour la réouverture. Quand le musée sera-t-il fermé ?"
❌ Cette question répète le passage - INTERDIT!

Générez EXACTEMENT ${questionCount} questions avec passage séparé.
Réponds UNIQUEMENT avec le JSON valide.
`;
  }

  /**
   * Get specialized prompt for Expression Écrite (Writing - Vocabulaire + Grammaire)
   * Students write articles, essays, or letters based on passages to test vocabulary and grammar
   */
  private static getExpressionEcritePrompt(
    content: string,
    courseTitle: string,
    lessonTitle: string,
    questionCount: number,
    difficulty: string,
    questionTypes: string[],
    minWords: number,
    maxWords: number,
    writingType: string,
    existingQuestions?: string[]
  ): string {
    const { preview, full } = this.prepareContentForPrompt(content);
    const writingTypeNames: Record<string, string> = {
      'article': 'un article argumentatif',
      'essay': 'un essai',
      'letter': 'une lettre formelle',
      'letter_formelle': 'une lettre formelle',
      'mail_professionnel': 'un courriel professionnel',
      'texte_argumentatif': 'un texte argumentatif',
      'synthese_opinion': 'une synthèse avec opinion',
      'recit_personnel': 'un récit personnel'
    };
    const writingTypeName = writingTypeNames[writingType] || 'un texte';

    return `
Vous êtes un PROFESSEUR EXPERT certifié TCF/TEF avec 10+ ans d'expérience dans la création de tâches d'EXPRESSION ÉCRITE professionnelles selon les standards officiels TCF/TEF.

⚠️ INSTRUCTION CRITIQUE - LISEZ D'ABORD:
IGNOREZ complètement les titres "${lessonTitle}" et "${courseTitle}".
UTILISEZ UNIQUEMENT le contenu du document ci-dessous.
Si le document contient des tâches d'écriture (Tâche 1, Tâche 2, etc.), UTILISEZ-LES COMPLÈTEMENT avec TOUTES leurs instructions.

CONTENU DU DOCUMENT (UTILISEZ-LE EN ENTIER):
<<<DOCUMENT_COMPLET>>>
${full}
<<<FIN_DOCUMENT_COMPLET>>>

IMPORTANT: Le document contient ${content.length} caractères.
TOUTES les tâches d'écriture DOIVENT être basées sur les instructions RÉELLES présentes dans ce document.

MISSION PROFESSIONNELLE:
1. IDENTIFIEZ les tâches d'écriture dans le document (Tâche 1, Tâche 2, etc.)
2. EXTRACTION COMPLÈTE: Extrayez TOUTES les instructions pour chaque tâche:
   - La SITUATION ou le SUJET
   - Les CONSIGNES détaillées (ce que l'étudiant doit faire)
   - La STRUCTURE RECOMMANDÉE (si présente)
   - Le PLAN DÉTAILLÉ (si présent)
   - Le VOCABULAIRE UTILE (si présent)
   - Les CRITÈRES D'ÉVALUATION (si présents)
   - Les CONSEILS PRATIQUES (si présents)
3. GÉNÉRATION: Créez ${questionCount} tâches d'expression écrite PROFESSIONNELLES basées sur les tâches réelles
4. TYPE D'ÉCRITURE: ${writingTypeName} (${writingType})
5. LIMITES DE MOTS: Minimum ${minWords} mots, Maximum ${maxWords} mots

STRUCTURE PROFESSIONNELLE OBLIGATOIRE POUR CHAQUE TÂCHE:

Pour chaque tâche d'Expression Écrite, vous DEVEZ fournir:

1. QUESTION TEXT (questionText):
   Format professionnel explicite:
   "TÂCHE [numéro] : [Type d'écriture] ([durée] - [minWords]-[maxWords] mots)
   
   SITUATION / SUJET :
   [Situation ou sujet extrait du document, expliqué clairement]
   
   CONSIGNES :
   [Liste claire et numérotée de ce que l'étudiant DOIT faire, extraite du document]
   
   VOTRE TÂCHE :
   [Instruction explicite de ce que l'étudiant doit produire]"

2. PASSAGE (passage):
   Contenu COMPLET incluant:
   - La situation/sujet complet
   - Toutes les consignes détaillées
   - La structure recommandée (si présente dans le document)
   - Le plan détaillé (si présent)
   - Le vocabulaire utile (si présent)
   - Les critères d'évaluation (si présents)
   - Les conseils pratiques (si présents)
   
   Le passage doit être de 300-1000 mots et contenir TOUTES les informations nécessaires pour que l'étudiant comprenne exactement ce qu'il doit faire.

3. EXPLANATION (explanation):
   Instructions détaillées pour l'étudiant:
   "STRUCTURE RECOMMANDÉE:
   [Structure extraite du document ou adaptée selon le type d'écriture]
   
   CRITÈRES D'ÉVALUATION:
   [Critères extraits du document ou standards TCF/TEF]
   
   CONSEILS PRATIQUES:
   [Conseils extraits du document ou adaptés]"

RÈGLES ABSOLUES:
- Si le document contient "Tâche 1: ...", "Tâche 2: ...", UTILISEZ TOUTES les instructions de ces tâches
- Si le document contient "STRUCTURE RECOMMANDÉE", "PLAN DÉTAILLÉ", "VOCABULAIRE UTILE", "CRITÈRES D'ÉVALUATION", "CONSEILS PRATIQUES", INCLUEZ-LES TOUS dans le passage
- Le questionText doit être EXPLICITE et CLARIFIER exactement ce que l'étudiant doit faire
- Le passage doit contenir TOUTES les informations nécessaires pour compléter la tâche
- NE PAS utiliser les titres "${lessonTitle}" ou "${courseTitle}" dans les questions
- Format TCF/TEF strict: instructions professionnelles et complètes
${existingQuestions && existingQuestions.length > 0 ? `
- TÂCHES EXISTANTES À ÉVITER:
${existingQuestions.slice(0, 5).map((q, i) => `${i + 1}. ${q.substring(0, 100)}...`).join('\n')}
` : ''}

FORMAT DE RÉPONSE JSON (OBLIGATOIRE):
{
  "questions": [
    {
      "section": "PARTIE 2 : EXPRESSION ÉCRITE",
      "questionText": "TÂCHE 1 : ${writingTypeName} (15 minutes - ${minWords}-${maxWords} mots)\\n\\nSITUATION :\\n[Description claire de la situation extraite du document]\\n\\nCONSIGNES :\\n1. [Première consigne explicite]\\n2. [Deuxième consigne explicite]\\n3. [Troisième consigne explicite]\\n\\nVOTRE TÂCHE :\\n[Instruction explicite de ce que l'étudiant doit produire, basée sur le document]",
      "type": "essay",
      "options": [],
      "correctAnswer": "",
      "explanation": "STRUCTURE RECOMMANDÉE:\\n[Structure détaillée extraite du document]\\n\\nCRITÈRES D'ÉVALUATION:\\n[Critères extraits du document]\\n\\nCONSEILS PRATIQUES:\\n[Conseils extraits du document]",
      "passage": "[Passage complet de 300-1000 mots contenant:\\n- Situation/Sujet complet\\n- Toutes les consignes détaillées\\n- Structure recommandée (si présente)\\n- Plan détaillé (si présent)\\n- Vocabulaire utile (si présent)\\n- Critères d'évaluation (si présents)\\n- Conseils pratiques (si présents)]",
      "minWords": ${minWords},
      "maxWords": ${maxWords},
      "writingType": "${writingType}",
      "points": 10,
      "category": "WRITING",
      "level": "${difficulty || 'B1'}"
    }
  ]
}

EXEMPLE PROFESSIONNEL COMPLET:

Si le document contient:
"Tâche 1 : Rédaction d'un courriel/message (15 minutes - 60-120 mots)
SITUATION : Vous avez acheté un billet de train pour Paris le 25 novembre, mais vous devez annuler votre voyage pour des raisons professionnelles urgentes. Vous écrivez au service client de la SNCF pour demander le remboursement de votre billet.
Dans votre message, vous devez :
·Expliquer la raison de votre annulation
·Fournir les informations sur votre réservation
·Demander les modalités de remboursement
·Adopter un ton poli et formel

STRUCTURE RECOMMANDÉE
1. Objet du mail (obligatoire)
2. Formule d'appel (2-3 mots)
3. Introduction (20-30 mots)
4. Développement (40-60 mots)
5. Conclusion et formule de politesse (15-20 mots)"

QUESTION TEXT ATTENDU:
"TÂCHE 1 : Rédaction d'un courriel/message (15 minutes - 60-120 mots)

SITUATION :
Vous avez acheté un billet de train pour Paris le 25 novembre, mais vous devez annuler votre voyage pour des raisons professionnelles urgentes. Vous écrivez au service client de la SNCF pour demander le remboursement de votre billet.

CONSIGNES :
1. Expliquer la raison de votre annulation
2. Fournir les informations sur votre réservation
3. Demander les modalités de remboursement
4. Adopter un ton poli et formel

VOTRE TÂCHE :
Rédigez un courriel professionnel de 60-120 mots au service client de la SNCF pour demander le remboursement de votre billet de train. Respectez la structure recommandée et utilisez un vocabulaire formel et poli."

PASSAGE ATTENDU:
[Passage complet de 300-1000 mots contenant TOUTES les instructions, la structure, le vocabulaire, les critères, et les conseils]

Générez EXACTEMENT ${questionCount} tâches d'expression écrite PROFESSIONNELLES avec instructions EXPLICITES et COMPLÈTES.
Réponds UNIQUEMENT avec le JSON valide.
`;
  }

  /**
   * Get specialized prompt for Listening Comprehension (Compréhension Orale)
   * Questions generated from audio/video transcription
   */
  private static getListeningComprehensionPrompt(
    transcription: string,
    courseTitle: string,
    lessonTitle: string,
    questionCount: number,
    difficulty: string,
    questionTypes: string[],
    audioUrl?: string | null,
    videoUrl?: string | null,
    existingQuestions?: string[]
  ): string {
    const { preview, full } = this.prepareContentForPrompt(transcription);
    return `
Vous êtes un expert en création de questions TCF/TEF pour la COMPRÉHENSION ORALE.

APERÇU DE LA TRANSCRIPTION:
"${preview}"

TRANSCRIPTION COMPLÈTE (ANALYSEZ TOUT LE TEXTE CI-DESSOUS):
<<<TRANSCRIPTION_COMPLÈTE>>>
${full}
<<<FIN_TRANSCRIPTION>>>

IMPORTANT: La transcription complète contient ${transcription.length} caractères. Utilisez TOUT le contenu disponible.

MISSION CRITIQUE:
1. ANALYSE: Analysez la transcription pour identifier les points clés, détails, contexte, ton, et informations importantes
2. GÉNÉRATION: Créez ${questionCount} questions BASÉES sur cette transcription selon le format TCF/TEF strict

RÈGLES ABSOLUES POUR COMPRÉHENSION ORALE:
- Format TCF/TEF: MCQ avec 4 options, une seule bonne réponse
- Questions doivent tester: détails spécifiques, idées principales, contexte, ton, inférence
- Les questions NE DOIVENT PAS répéter la transcription mot pour mot
- Chaque question doit être claire et testable après une seule écoute
- Options doivent être plausibles mais une seule est correcte

TYPES DE QUESTIONS AUTORISÉS:
- MCQ: Choisir la bonne réponse parmi 4 options après avoir écouté
- True/False: Vrai ou Faux basé sur le contenu audio/vidéo

NIVEAU: ${difficulty || 'moyen'}
TYPES DE QUESTIONS: ${questionTypes.join(', ')}

FORMAT DE RÉPONSE JSON (OBLIGATOIRE):
{
  "questions": [
    {
      "questionText": "Question courte et claire (10-20 mots max) selon format TCF/TEF",
      "type": "multiple-choice",
      "options": ["Option A", "Option B", "Option C", "Option D"],
      "correctAnswer": 0,
      "explanation": "Explication courte de la réponse (30-50 mots)",
      "points": 1,
      "category": "LISTENING",
      "level": "${difficulty || 'B1'}"
    }
  ]
}

EXEMPLES POUR COMPRÉHENSION ORALE:

TRANSCRIPTION (exemple):
"Demain, il fera beau. On pourra aller à la plage. N'oubliez pas votre crème solaire."

QUESTION (correcte):
"Que prévoit la météo pour demain ?"
Options: ["Il va pleuvoir", "Il va faire beau", "Il va neiger", "Il fera froid"]
CorrectAnswer: 1

Générez EXACTEMENT ${questionCount} questions robustes avec les bonnes réponses.
Réponds UNIQUEMENT avec le JSON valide.
`;
  }

  /**
   * Get specialized prompt for Reading Comprehension (Compréhension Écrite)
   * Questions generated from written passages with passage separation
   */
  private static getReadingComprehensionPrompt(
    content: string,
    courseTitle: string,
    lessonTitle: string,
    questionCount: number,
    difficulty: string,
    questionTypes: string[],
    existingQuestions?: string[]
  ): string {
    const { preview, full } = this.prepareContentForPrompt(content);
    return `
Vous êtes un PROFESSEUR EXPERT certifié TCF/TEF avec 10+ ans d'expérience dans la création de questions OFFICIELLES selon les standards TCF/TEF.
Votre mission est de créer des questions PROFESSIONNELLES pour la COMPRÉHENSION ÉCRITE qui respectent rigoureusement le format et le niveau de difficulté TCF/TEF (A1-C2).
Chaque question doit être alignée avec les standards officiels TCF/TEF et tester véritablement la compréhension du français écrit.

⚠️ INSTRUCTION CRITIQUE - LISEZ D'ABORD:
IGNOREZ complètement les titres "${lessonTitle}" et "${courseTitle}".
UTILISEZ UNIQUEMENT le contenu du document ci-dessous.
Chaque question DOIT référencer un détail, fait, ou concept SPÉCIFIQUE du document.

CONTENU DU DOCUMENT (UTILISEZ-LE EN ENTIER):
<<<DOCUMENT_COMPLET>>>
${full}
<<<FIN_DOCUMENT_COMPLET>>>

IMPORTANT: Le document contient ${content.length} caractères.
TOUTES les questions DOIVENT être basées sur des informations présentes dans ce document.
Chaque question DOIT référencer un élément SPÉCIFIQUE du document TCF/TEF.
Les questions doivent tester la compréhension du CONTENU, pas des concepts généraux.

MISSION CRITIQUE:
1. EXTRACTION DU PASSAGE: Identifiez un passage LONG de 300-1500 mots dans le contenu source qui servira de TEXTE À LIRE
   - Utilisez le contenu RÉEL du document (pas de résumé)
   - Sélectionnez un passage cohérent et complet
   - Le passage doit contenir suffisamment d'informations pour générer des questions variées
   - IMPORTANT: Ce passage sera affiché aux étudiants pour qu'ils le lisent avant de répondre
2. GÉNÉRATION DE QUESTIONS: Créez ${questionCount} questions BASÉES sur des détails SPÉCIFIQUES de ce passage
   - Chaque question doit tester la compréhension d'un élément CONCRET du passage
   - Les questions NE DOIVENT PAS répéter le passage mot pour mot

RÈGLES ABSOLUES POUR COMPRÉHENSION ÉCRITE:
- Le PASSAGE et la QUESTION doivent être COMPLÈTEMENT DIFFÉRENTS
- Le passage = texte LONG à lire/comprendre (500-2000+ mots, plusieurs paragraphes)
- La question = ce qui teste la compréhension, l'inférence, les idées principales, les détails
- Format TCF/TEF strict: 4 options pour MCQ, une seule bonne réponse
- Questions doivent tester: idées principales, détails spécifiques, inférence, contexte, structure du texte
- NE PAS utiliser "${lessonTitle}" ou "${courseTitle}" dans les questions
${existingQuestions && existingQuestions.length > 0 ? `
- QUESTIONS EXISTANTES À ÉVITER (CRITIQUE - NE PAS RÉPÉTER):
${existingQuestions.slice(0, 10).map((q, i) => `${i + 1}. ${q.substring(0, 100)}...`).join('\n')}

IMPORTANT: Générer des questions COMPLÈTEMENT DIFFÉRENTES de celles listées ci-dessus.
Éviter toute répétition, reformulation ou question similaire. Chaque question doit être UNIQUE.
` : ''}

TYPES DE QUESTIONS AUTORISÉS:
- MCQ: Choisir la bonne réponse parmi 4 options après avoir lu le passage
- True/False: Vrai ou Faux basé sur le contenu du passage
- Short-answer: Réponse courte basée sur la compréhension du texte

NIVEAU: ${difficulty || 'moyen'}
TYPES DE QUESTIONS: ${questionTypes.join(', ')}

FORMAT DE RÉPONSE JSON (OBLIGATOIRE):
{
  "passage": "Passage de 300-1500 mots extrait du contenu réel (ce passage sera affiché aux étudiants)",
  "questions": [
    {
      "passage": "Même passage de 300-1500 mots (identique pour toutes les questions de cette série)",
      "questionText": "Question claire testant la compréhension du passage (sans répéter le texte)",
      "type": "multiple-choice",
      "options": ["A) Option A réaliste", "B) Option B réaliste ✓", "C) Option C réaliste", "D) Option D réaliste"],
      "correctAnswer": 1,
      "explanation": "Explication courte de la réponse",
      "points": 1,
      "category": "READING",
      "level": "${difficulty || 'B1'}"
    }
  ]
}

⚠️ CRITIQUE - MARQUAGE DES RÉPONSES ET DISTRIBUTION:
- Dans le tableau "options", marquez la réponse correcte avec le symbole ✓ directement dans le texte
- IMPORTANT: Variez la position de la réponse correcte! Ne mettez PAS toujours le ✓ sur l'option B!
- Distribution cible: ~25% sur A, ~25% sur B, ~25% sur C, ~25% sur D
- Le champ "correctAnswer" doit indiquer l'index (0=A, 1=B, 2=C, 3=D) de l'option avec le ✓

EXEMPLES POUR COMPRÉHENSION ÉCRITE (VARIEZ LES RÉPONSES CORRECTES):

PASSAGE (exemple):
"Le musée sera fermé lundi pour travaux. Les visiteurs devront attendre mardi pour la réouverture. Les travaux concernent la rénovation des salles d'exposition principale."

QUESTION 1 (réponse correcte sur C):
"Quand le musée sera-t-il fermé ?"
Options: ["A) Samedi", "B) Dimanche", "C) Lundi ✓", "D) Mardi"]
CorrectAnswer: 2

QUESTION 2 (réponse correcte sur A):
"Quand le musée rouvrira-t-il ?"
Options: ["A) Mardi ✓", "B) Mercredi", "C) Jeudi", "D) Vendredi"]
CorrectAnswer: 0

QUESTION 3 (réponse correcte sur D):
"Quel est le but des travaux mentionnés dans le texte ?"
Options: ["A) Agrandir le musée", "B) Construire un nouveau bâtiment", "C) Réparer les toits", "D) Rénover les salles ✓"]
CorrectAnswer: 3

⚠️ NE PAS TOUJOURS METTRE LE ✓ SUR B! Variez entre A, B, C, D de manière équilibrée!

QUESTION (incorrecte - NE PAS FAIRE):
"Le musée sera fermé lundi pour travaux. Les visiteurs devront attendre mardi pour la réouverture. Quand le musée sera-t-il fermé ?"
❌ Cette question répète le passage - INTERDIT!

Générez EXACTEMENT ${questionCount} questions robustes avec passage séparé.
Réponds UNIQUEMENT avec le JSON valide.
`;
  }

  /**
   * Get standard prompt for other categories
   */
  private static getStandardPrompt(
    content: string,
    courseTitle: string,
    lessonTitle: string,
    questionCount: number,
    category: string,
    difficulty: string,
    questionTypes: string[],
    categoryInstructions: any,
    difficultyInstructions: any,
    existingQuestions?: string[]
  ): string {
    const { preview, full } = this.prepareContentForPrompt(content);
    return `
Vous êtes un expert en création de questions TCF/TEF de haute qualité.

⚠️ INSTRUCTION CRITIQUE - LISEZ D'ABORD:
IGNOREZ complètement les titres "${lessonTitle}" et "${courseTitle}".
UTILISEZ UNIQUEMENT le contenu du document ci-dessous pour générer les questions.
NE RÉUTILISEZ JAMAIS les titres dans les questions ou les options.
Chaque question DOIT référencer un détail, fait, ou concept SPÉCIFIQUE du document.

CONTENU DU DOCUMENT (UTILISEZ-LE EN ENTIER - C'EST LA SEULE SOURCE):
<<<DOCUMENT_COMPLET>>>
${full}
<<<FIN_DOCUMENT_COMPLET>>>

IMPORTANT: Le document contient ${content.length} caractères.
TOUTES les questions DOIVENT être basées sur des informations, détails, ou concepts
présents dans ce document. Ne créez pas de questions génériques.

MISSION CRITIQUE:
1. ANALYSER le document pour identifier:
   - Les informations spécifiques mentionnées
   - Les détails concrets (dates, lieux, raisons, etc.)
   - Les concepts expliqués
   - Les exemples donnés
2. GÉNÉRER ${questionCount} questions qui testent la compréhension de ces éléments RÉELS
3. RESPECTER les standards TCF/TEF officiels

RÈGLES ABSOLUES:
- Questions basées UNIQUEMENT sur le contenu fourni (pas de connaissances générales)
- Chaque question doit référencer un élément SPÉCIFIQUE du document
- Format TCF/TEF strict: MCQ avec 4 options réalistes et plausibles
- UNE SEULE bonne réponse par question
- Options variées et crédibles (pas d'indices évidents)
- Répartition aléatoire des bonnes réponses (A, B, C, D)
- NE PAS utiliser "${lessonTitle}" ou "${courseTitle}" dans les questions
${existingQuestions && existingQuestions.length > 0 ? `
- QUESTIONS EXISTANTES À ÉVITER (CRITIQUE - NE PAS RÉPÉTER):
${existingQuestions.slice(0, 10).map((q, i) => `${i + 1}. ${q.substring(0, 100)}...`).join('\n')}

IMPORTANT: Générer des questions COMPLÈTEMENT DIFFÉRENTES de celles listées ci-dessus.
Éviter toute répétition, reformulation ou question similaire. Chaque question doit être UNIQUE.
` : ''}

QUALITÉ DES OPTIONS MCQ:
- ⚠️ CRITIQUE: Distribution ÉQUILIBRÉE des bonnes réponses!
- Option A correcte: ~25% du temps
- Option B correcte: ~25% du temps  
- Option C correcte: ~25% du temps
- Option D correcte: ~25% du temps
- Toutes les options doivent être grammaticalement correctes
- Éviter les indices comme "toutes les réponses ci-dessus"
- Les distracteurs doivent être PLAUSIBLES et basés sur le contenu (pas "Vrai/Faux" ou options trop courtes)
- Chaque distractor doit être une réponse crédible qui pourrait être choisie par erreur

TYPES DE QUESTIONS AUTORISÉS: ${questionTypes.join(', ')}
CATÉGORIE: ${category || 'générale'}
NIVEAU: ${difficulty || 'moyen'}
INSTRUCTIONS SPÉCIFIQUES: ${categoryInstructions[category as keyof typeof categoryInstructions] || 'Questions générales de français.'}

FORMAT DE RÉPONSE JSON (OBLIGATOIRE):
{
  "questions": [
    {
      "questionText": "Question claire et précise basée sur le contenu",
      "type": "multiple-choice",
      "options": ["Option A réaliste et plausible", "Option B réaliste et plausible", "Option C réaliste et plausible", "Option D réaliste et plausible"],
      "correctAnswer": 0,
      "explanation": "Explication courte et claire",
      "points": 1,
      "category": "${category?.toUpperCase() || 'GENERAL'}",
      "level": "${difficulty || 'B1'}",
      "passage": null
    }
  ]
}

EXEMPLES DE BONNES QUESTIONS (VARIEZ LES RÉPONSES CORRECTES):

Si le contenu parle de "Marie visite Paris en été":

✅ QUESTION 1 (réponse sur A):
"Quand Marie visite-t-elle Paris ?"
Options: ["En été ✓", "Au printemps", "En automne", "En hiver"]
CorrectAnswer: 0

✅ QUESTION 2 (réponse sur C):
"Où Marie se rend-elle ?"
Options: ["Lyon", "Marseille", "Paris ✓", "Lille"]
CorrectAnswer: 2

✅ QUESTION 3 (réponse sur D):
"Combien de temps Marie reste-t-elle ?"
Options: ["1 jour", "3 jours", "1 semaine", "2 semaines ✓"]
CorrectAnswer: 3

❌ MAUVAISE QUESTION:
"Marie visite Paris en été. Quand Marie visite-t-elle Paris ?"
(Répète l'information - interdit!)

❌ MAUVAIS DISTRACTEURS:
Options: ["Vrai", "Faux", "Oui", "Non"]
(Trop courts et évidents - interdit!)

⚠️ DISTRIBUTION OBLIGATOIRE:
- Question 1: correctAnswer: 0 (Option A) ✓
- Question 2: correctAnswer: 2 (Option C) ✓
- Question 3: correctAnswer: 1 (Option B) ✓
- Question 4: correctAnswer: 3 (Option D) ✓
- Question 5: correctAnswer: 0 (Option A) ✓
- Continuez à varier pour éviter les patterns!

Générez EXACTEMENT ${questionCount} questions de qualité professionnelle.
Réponds UNIQUEMENT avec le JSON valide.
`;
  }

  /**
   * Generate realistic MCQ options based on content and category
   */
  private static generateRealisticOptions(content: string, category: string = 'general', questionIndex: number = 0): string[] {
    // Extract key phrases and concepts from content
    const contentWords = content.split(/\s+/).filter(word => word.length > 3);
    const keyPhrases = contentWords.slice(0, 20); // Get first 20 meaningful words

    // Category-specific option templates
    const optionTemplates = {
      grammar: [
        () => `${keyPhrases[questionIndex % keyPhrases.length]} - règle de grammaire correcte`,
        () => `Usage incorrect de ${keyPhrases[(questionIndex + 1) % keyPhrases.length]}`,
        () => `Exception grammaticale pour ${keyPhrases[(questionIndex + 2) % keyPhrases.length]}`,
        () => `Conjugaison erronée de ${keyPhrases[(questionIndex + 3) % keyPhrases.length]}`
      ],
      vocabulary: [
        () => `Définition exacte de ${keyPhrases[questionIndex % keyPhrases.length]}`,
        () => `Synonyme de ${keyPhrases[(questionIndex + 1) % keyPhrases.length]}`,
        () => `Contexte d'usage de ${keyPhrases[(questionIndex + 2) % keyPhrases.length]}`,
        () => `Nuance sémantique de ${keyPhrases[(questionIndex + 3) % keyPhrases.length]}`
      ],
      reading: [
        () => `Idée principale: ${keyPhrases[questionIndex % keyPhrases.length]}`,
        () => `Détail secondaire: ${keyPhrases[(questionIndex + 1) % keyPhrases.length]}`,
        () => `Implication du texte sur ${keyPhrases[(questionIndex + 2) % keyPhrases.length]}`,
        () => `Conclusion erronée sur ${keyPhrases[(questionIndex + 3) % keyPhrases.length]}`
      ],
      listening: [
        () => `Information claire sur ${keyPhrases[questionIndex % keyPhrases.length]}`,
        () => `Détail mentionné: ${keyPhrases[(questionIndex + 1) % keyPhrases.length]}`,
        () => `Inference sur ${keyPhrases[(questionIndex + 2) % keyPhrases.length]}`,
        () => `Information non mentionnée: ${keyPhrases[(questionIndex + 3) % keyPhrases.length]}`
      ]
    };

    // Get templates for category or use general
    const templates = optionTemplates[category as keyof typeof optionTemplates] || [
      () => `Réponse basée sur ${keyPhrases[questionIndex % keyPhrases.length]}`,
      () => `Alternative avec ${keyPhrases[(questionIndex + 1) % keyPhrases.length]}`,
      () => `Explication de ${keyPhrases[(questionIndex + 2) % keyPhrases.length]}`,
      () => `Analyse de ${keyPhrases[(questionIndex + 3) % keyPhrases.length]}`
    ];

    // Generate 4 unique options
    const options = templates.map((template, index) => {
      try {
        return template();
      } catch {
        return `Option ${String.fromCharCode(65 + index)} basée sur le contenu`;
      }
    });

    return options;
  }

  // Generate AI chat response
  static async generateChatResponse(message: string, context: { lessonTitle: string, courseTitle: string, content: string }): Promise<{ response: string }> {
    const prompt = `
      Vous êtes un assistant IA spécialisé dans l'éducation du français.
      Vous aidez les étudiants à comprendre leur cours.
      
      Contexte du cours:
      - Titre du cours: ${context.courseTitle}
      - Titre de la leçon: ${context.lessonTitle}
      - Contenu: ${context.content}
      
      Question de l'étudiant: ${message}
      
      Répondez de manière pédagogique, claire et encourageante.
      Si la question n'est pas liée au cours, redirigez poliment vers le contenu du cours.
      Réponse en français.
    `

    // Use Mistral KEY_2 for course page conversation responses
    const response = await mistralApiManager.generateContent(prompt, {
      model: 'mistral-small-latest',
      maxTokens: 500,
      temperature: 0.7,
      useKey2: true // Use KEY_2 for course page
    })

    return { response }
  }

  // Transcription generation using AssemblyAI (streaming ASR service)
  // WITH DATABASE CACHING: Generate once, store in database, reuse forever
  static async generateTranscription(videoUrl: string, lessonTitle: string, courseTitle: string, lessonId?: string): Promise<{ transcription: string }> {
    try {
      if (!videoUrl || typeof videoUrl !== 'string' || !videoUrl.startsWith('http')) {
        return { transcription: '' };
      }

      const uniqueKey = lessonId || AIService.getUniqueVideoKey(videoUrl);
      const cacheKey = `transcription:cache:${uniqueKey}`;
      const lockKey = `transcription:lock:${uniqueKey}`;

      // 1. Check Redis Cache
      const redisCached = await cacheService.get<string>(cacheKey);
      if (redisCached) {
        return { transcription: redisCached };
      }

      // 2. Check Database Cache
      const dbCached = await AIService.getCachedTranscriptionFromDB(videoUrl, lessonId);
      if (dbCached) {
        // Hydrate Redis for next time
        await cacheService.set(cacheKey, dbCached, 24 * 60 * 60 * 1000); // 24 hours
        return { transcription: dbCached };
      }

      // 3. Check for in-progress transcription (concurrency control)
      const isProcessing = await cacheService.get(lockKey);
      if (isProcessing) {
        console.log(`⏳ Transcription already in progress for: ${videoUrl}`);
        return { transcription: 'PROCESSING' };
      }

      // 4. Set lock and proceed
      await cacheService.set(lockKey, 'true', 10 * 60 * 1000); // 10 min timeout lock

      console.log('📝 Generating new transcription...');
      const audioUrl = AIService.buildCloudinaryAudioUrl(videoUrl);

      // Async generation (long running)
      AIService.transcribeWithAssemblyAI(audioUrl).then(async (result) => {
        if (result.transcription && result.transcription.trim().length > 0) {
          // Store in DB
          await AIService.cacheTranscriptionInDB(videoUrl, result.transcription, lessonId);
          // Store in Redis
          await cacheService.set(cacheKey, result.transcription, 24 * 60 * 60 * 1000);
          // Trigger Pusher using the SAME uniqueKey used for caching/locking
          await pusherService.sendTranscriptionUpdate(videoUrl, result.transcription, uniqueKey);
        }
        // Always release lock
        await cacheService.delete(lockKey);
      }).catch(async (err) => {
        console.error('❌ Async transcription failed:', err);
        await cacheService.delete(lockKey);
      });

      return { transcription: 'PROCESSING' };

    } catch (error: any) {
      console.error('❌ Error in generateTranscription:', error.message);
      return { transcription: '' };
    }
  }

  // Helper to generate a unique key for a video URL
  private static getUniqueVideoKey(url: string): string {
    try {
      // Normalize URL but KEEP query params that identify the specific video
      // Many platforms use query params for video identification (e.g. ?v=...)
      // However, we should remove transient params like time, resolution, session tokens
      const urlObj = new URL(url);

      // Standardize Cloudinary and other video hosting URLs
      // Keeping original URL for hashing is safer than partial normalization
      // unless we are 100% sure what parts represent the content.
      return Buffer.from(url).toString('base64').substring(0, 50);
    } catch (e) {
      return Buffer.from(url).toString('base64').substring(0, 50);
    }
  }

  // Get cached transcription from database (by lessonId or videoUrl)
  private static async getCachedTranscriptionFromDB(videoUrl: string, lessonId?: string): Promise<string | null> {
    try {
      // Normalize videoUrl for matching (remove query params, transformations)
      const normalizeUrl = (url: string): string => {
        return url; // Treat different URLs as different content (safest for playlists)
      };

      const normalizedUrl = normalizeUrl(videoUrl);

      // Try lessonId match first (STRICTEST)
      if (lessonId) {
        let lesson = await (prisma.courseLesson.findUnique as any)({
          where: { id: lessonId },
          select: { transcription: true }
        });
        if (lesson?.transcription) {
          console.log(`✅ Found cached transcription in database (by lessonId: ${lessonId})`);
          return lesson.transcription.trim();
        }
      }

      // Try exact URL match second
      let lesson = await (prisma.courseLesson.findFirst as any)({
        where: {
          videoUrl: videoUrl,
          transcription: {
            not: null
          }
        },
        select: {
          transcription: true,
          id: true,
          title: true,
          videoUrl: true
        }
      });

      // If no exact match, try normalized URL
      if (!lesson || !lesson.transcription) {
        const allLessons = await (prisma.courseLesson.findMany as any)({
          where: {
            videoUrl: {
              not: null
            },
            transcription: {
              not: null
            }
          },
          select: {
            transcription: true,
            id: true,
            title: true,
            videoUrl: true
          }
        });

        // Find by normalized URL match
        lesson = allLessons.find((l: any) => {
          if (!l.videoUrl) return false;
          const normalized = normalizeUrl(l.videoUrl);
          return normalized === normalizedUrl || l.videoUrl.includes(normalizedUrl) || normalizedUrl.includes(l.videoUrl);
        });
      }

      if (lesson && lesson.transcription && typeof lesson.transcription === 'string' && lesson.transcription.trim().length > 0) {
        console.log('✅ Found cached transcription in database');
        console.log(`📝 Lesson: ${lesson.title} (ID: ${lesson.id})`);
        console.log(`📊 Transcription length: ${lesson.transcription.length} characters`);
        return lesson.transcription.trim();
      }

      console.log('📝 No cached transcription found in database for video URL');
      return null;
    } catch (error: any) {
      // Don't fail if database check fails - just generate new transcription
      console.warn('⚠️ Error checking transcription cache in database (non-critical):', error?.message || error);
      return null;
    }
  }

  // Cache transcription in database (by lessonId or videoUrl)
  private static async cacheTranscriptionInDB(videoUrl: string, transcriptionText: string, lessonId?: string): Promise<void> {
    try {
      if (!transcriptionText || transcriptionText.trim().length === 0) {
        console.warn('⚠️ Empty transcription - not caching');
        return;
      }

      // Normalize videoUrl for matching
      const normalizeUrl = (url: string): string => {
        return url; // Unique per URL
      };

      const normalizedUrl = normalizeUrl(videoUrl);

      // Try lessonId update first
      if (lessonId) {
        try {
          await (prisma.courseLesson.update as any)({
            where: { id: lessonId },
            data: { transcription: transcriptionText.trim() }
          });
          console.log(`✅ Transcription cached in database (by lessonId: ${lessonId})`);
          return;
        } catch (e) {
          console.warn(`⚠️ Failed to update transcription by lessonId ${lessonId}:`, e);
        }
      }

      // Try exact URL match second
      let result = await (prisma.courseLesson.updateMany as any)({
        where: {
          videoUrl: videoUrl
        },
        data: {
          transcription: transcriptionText.trim()
        }
      });

      if (result.count > 0) {
        console.log(`✅ Transcription cached in database for ${result.count} lesson(s)`);
        console.log(`📊 Transcription length: ${transcriptionText.length} characters`);
        return;
      }

      // Try normalized URL match
      const allLessons = await (prisma.courseLesson.findMany as any)({
        where: {
          videoUrl: {
            not: null
          }
        },
        select: {
          id: true,
          title: true,
          videoUrl: true
        }
      });

      const matchingLesson = allLessons.find((l: any) => {
        if (!l.videoUrl) return false;
        const normalized = normalizeUrl(l.videoUrl);
        return normalized === normalizedUrl || l.videoUrl.includes(normalizedUrl) || normalizedUrl.includes(l.videoUrl);
      });

      if (matchingLesson) {
        await (prisma.courseLesson.update as any)({
          where: { id: matchingLesson.id },
          data: { transcription: transcriptionText.trim() }
        });
        console.log(`✅ Transcription cached in database (matched by normalized URL): ${matchingLesson.title}`);
      } else {
        console.warn('⚠️ Could not find lesson to cache transcription - transcription will not be cached');
        console.warn('⚠️ Video URL:', videoUrl);
      }
    } catch (error: any) {
      console.error('❌ Failed to cache transcription in database:', error?.message || error);
      // Don't throw - caching failure shouldn't break transcription
    }
  }


  // AssemblyAI Streaming Transcription Method
  // WITH RETRY LOGIC: Handles network failures with exponential backoff
  private static async transcribeWithAssemblyAI(audioUrl: string): Promise<{ transcription: string }> {
    const maxRetries = 3;
    let retryCount = 0;
    let lastError: any = null;

    // Retry loop for network failures
    while (retryCount < maxRetries) {
      try {
        // Validate AssemblyAI API key
        if (!process.env.ASSEMBLYAI_API_KEY || process.env.ASSEMBLYAI_API_KEY.trim() === '') {
          console.warn('⚠️ ASSEMBLYAI_API_KEY is not configured. Install: npm install assemblyai');
          console.warn('⚠️ Get API key from: https://www.assemblyai.com/');
          throw new Error('AssemblyAI API key not configured');
        }

        if (retryCount > 0) {
          console.log(`🔄 AssemblyAI: Retry attempt ${retryCount}/${maxRetries - 1}`);
        } else {
          console.log('🎤 AssemblyAI: Starting streaming transcription');
        }
        console.log('🔗 Audio URL:', audioUrl);

        // Use AssemblyAI SDK (imported at top level)
        const client = new AssemblyAI({
          apiKey: process.env.ASSEMBLYAI_API_KEY
        });

        // Submit transcription job with streaming URL
        // Add timeout for initial API call (60 seconds)
        console.log('📡 AssemblyAI: Submitting transcription job (streaming)...');
        const submitPromise = client.transcripts.transcribe({
          audio_url: audioUrl,
          language_code: 'fr', // French language
          punctuate: true,
          format_text: true,
          speaker_labels: false,
          auto_highlights: false,
          sentiment_analysis: false,
          entity_detection: false
        });

        // Add timeout for submission (60 seconds)
        const timeoutPromise = new Promise((_, reject) =>
          setTimeout(() => reject(new Error('AssemblyAI submission timeout: Request exceeded 60 seconds')), 60000)
        );

        const transcript = await Promise.race([submitPromise, timeoutPromise]) as any;

        // Poll for completion (AssemblyAI returns "queued" or "processing" initially)
        // IMPORTANT: Handle queued status - can take longer due to concurrency limits
        const initialStatus = (transcript as any).status;
        if (initialStatus && initialStatus !== 'completed' && initialStatus !== 'error') {
          console.log(`⏳ AssemblyAI: Status is "${(transcript as any).status}", polling for completion...`);

          let pollCount = 0;
          let isQueued = initialStatus === 'queued';
          // If queued, allow up to 5 minutes (300 seconds) - concurrency limits can cause delays
          // If processing, allow up to 2 minutes (120 seconds) - normal processing time
          const maxPolls = isQueued ? 300 : 120; // 5 minutes for queued, 2 minutes for processing
          const pollInterval = 2000; // Poll every 2 seconds (less aggressive for queued requests)

          console.log(`⏳ AssemblyAI: ${isQueued ? 'Request is QUEUED (concurrency limit) - will wait up to 5 minutes' : 'Request is PROCESSING - will wait up to 2 minutes'}`);

          while (pollCount < maxPolls) {
            const currentStatus = (transcript as any).status;
            if (currentStatus === 'completed' || currentStatus === 'error') break;

            // Wait before polling
            await new Promise(resolve => setTimeout(resolve, pollInterval));

            try {
              const updatedTranscript = await client.transcripts.get(transcript.id);
              const newStatus = updatedTranscript.status;

              if (newStatus === 'completed') {
                Object.assign(transcript, updatedTranscript);
                const elapsedSeconds = Math.floor((pollCount * pollInterval) / 1000);
                console.log(`✅ AssemblyAI: Transcription completed after ${elapsedSeconds}s`);
                break;
              }

              if (newStatus === 'error') {
                (transcript as any).status = 'error';
                (transcript as any).error = updatedTranscript.error;
                break;
              }

              // Update status tracking
              (transcript as any).status = newStatus;

              // If status changed from queued to processing, update expectations
              if (isQueued && newStatus === 'processing') {
                isQueued = false;
                console.log('✅ AssemblyAI: Request moved from QUEUED to PROCESSING - transcription started');
              }

            } catch (pollError: any) {
              console.warn('⚠️ Error polling transcript status:', pollError?.message);
              // Continue polling - don't give up on network errors
            }

            pollCount++;
            const elapsedSeconds = Math.floor((pollCount * pollInterval) / 1000);

            // Log progress every 10 seconds for queued, every 5 seconds for processing
            if (isQueued) {
              // Log every 10 seconds (every 5 polls since pollInterval is 2000ms)
              if (pollCount % 5 === 0) {
                console.log(`⏳ AssemblyAI: Still queued (waiting for capacity)... (${elapsedSeconds}s elapsed)`);
              }
            } else {
              // Log every 5 seconds (every 2-3 polls)
              if (pollCount % 3 === 0) {
                console.log(`⏳ AssemblyAI: Still processing... (${elapsedSeconds}s elapsed)`);
              }
            }
          }

          // Check if we timed out
          if (pollCount >= maxPolls && (transcript as any).status !== 'completed' && (transcript as any).status !== 'error') {
            const elapsedSeconds = Math.floor((pollCount * pollInterval) / 1000);
            console.warn(`⚠️ AssemblyAI: Polling timeout after ${elapsedSeconds}s. Final status: ${(transcript as any).status}`);
            throw new Error(`AssemblyAI transcription timeout: Still ${(transcript as any).status} after ${elapsedSeconds} seconds`);
          }
        }

        const finalStatus = (transcript as any).status;
        if (finalStatus === 'error') {
          const error = (transcript as any).error;
          console.error('❌ AssemblyAI transcription error:', error);
          throw new Error(`AssemblyAI error: ${error}`);
        }

        if (finalStatus !== 'completed') {
          console.warn('⚠️ AssemblyAI transcription not completed:', finalStatus);
          throw new Error(`AssemblyAI status: ${finalStatus}`);
        }

        if (!transcript.text || transcript.text.trim().length === 0) {
          console.warn('⚠️ AssemblyAI returned empty transcription');
          throw new Error('Empty transcription from AssemblyAI');
        }

        // Format with timestamps if available
        let formattedTranscription = '';

        if (transcript.words && transcript.words.length > 0) {
          console.log('📊 AssemblyAI: Formatting with word-level timestamps');
          let currentMinute = -1;

          transcript.words.forEach((word: any) => {
            const startTime = word.start || 0;
            const wordMinute = Math.floor(startTime / 60000); // AssemblyAI uses milliseconds

            if (wordMinute !== currentMinute) {
              currentMinute = wordMinute;
              const seconds = Math.floor((startTime % 60000) / 1000);
              formattedTranscription += `\n[${wordMinute}:${seconds.toString().padStart(2, '0')}] `;
            }

            formattedTranscription += `${word.text} `;
          });
        } else {
          // Fallback to plain text
          formattedTranscription = transcript.text;
        }

        console.log('✅ AssemblyAI: Transcription completed successfully');
        console.log(`📊 Text length: ${formattedTranscription.length} characters`);
        console.log(`⏱️ Audio duration: ${transcript.audio_duration}ms`);

        return { transcription: formattedTranscription.trim() };

      } catch (error: any) {
        lastError = error;
        const errorMessage = error?.message || String(error);
        const isNetworkError =
          errorMessage.includes('fetch failed') ||
          errorMessage.includes('Network') ||
          errorMessage.includes('ECONNREFUSED') ||
          errorMessage.includes('ETIMEDOUT') ||
          errorMessage.includes('ENOTFOUND') ||
          errorMessage.includes('timeout') ||
          error?.code === 'ERR_NETWORK' ||
          error?.code === 'ECONNREFUSED' ||
          error?.code === 'ETIMEDOUT';

        if (isNetworkError && retryCount < maxRetries - 1) {
          retryCount++;
          const backoffDelay = Math.min(2000 * retryCount, 10000); // Exponential backoff, max 10s
          console.warn(`⚠️ AssemblyAI network error (attempt ${retryCount}/${maxRetries}): ${errorMessage}`);
          console.log(`⏳ Retrying in ${backoffDelay}ms...`);
          await new Promise(resolve => setTimeout(resolve, backoffDelay));
          continue; // Retry the entire operation
        }

        // If not a network error, or max retries reached, throw immediately
        console.error('❌ AssemblyAI transcription failed:', errorMessage);
        throw error;
      }
    }

    // If we exhausted all retries, throw the last error
    console.error(`❌ AssemblyAI transcription failed after ${maxRetries} attempts`);
    throw lastError || new Error('AssemblyAI transcription failed: Unknown error');
  }


  private static buildCloudinaryAudioUrl(videoUrl: string): string {
    // Convert video URL to audio format for better transcription
    if (!videoUrl.includes('cloudinary.com')) return videoUrl;
    if (videoUrl.includes('/video/upload/')) {
      return videoUrl.replace('/video/upload/', '/video/upload/f_mp3,q_auto/');
    }
    if (videoUrl.includes('/upload/')) {
      return videoUrl.replace('/upload/', '/upload/f_mp3,q_auto/');
    }
    return videoUrl;
  }


  private static async downloadMediaBuffer(sourceUrl: string): Promise<Buffer> {
    const { URL } = await import('url');
    const https = await import('https');
    const urlObj = new URL(sourceUrl);
    const MAX_SIZE = 200 * 1024 * 1024; // 200 MB limit

    return new Promise((resolve, reject) => {
      const req = https.get({
        protocol: urlObj.protocol,
        hostname: urlObj.hostname,
        path: urlObj.pathname + urlObj.search,
        headers: {
          'User-Agent': 'AuraTranscriptionService/1.0',
          'Accept': '*/*'
        }
      }, (res: any) => {
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          // follow redirect
          resolve(AIService.downloadMediaBuffer(res.headers.location));
          return;
        }

        if (res.statusCode !== 200) {
          reject(new Error(`Download failed with status ${res.statusCode}`));
          return;
        }

        const chunks: Buffer[] = [];
        let downloaded = 0;

        res.on('data', (chunk: Buffer) => {
          downloaded += chunk.length;
          if (downloaded > MAX_SIZE) {
            res.destroy();
            reject(new Error('Media file exceeds maximum allowed size'));
            return;
          }
          chunks.push(chunk);
        });

        res.on('end', () => resolve(Buffer.concat(chunks)));
      });

      req.setTimeout(60000, () => {
        req.destroy();
        reject(new Error('Download timeout after 60 seconds'));
      });

      req.on('error', reject);
    });
  }

  private static formatDeepgramResult(alternative: any): string {
    try {
      let transcriptionText = '';
      if (alternative?.paragraphs?.paragraphs) {
        alternative.paragraphs.paragraphs.forEach((para: any) => {
          const startTime = para.start || 0;
          const minutes = Math.floor(startTime / 60);
          const seconds = Math.floor(startTime % 60);
          const timestamp = `[${minutes}:${seconds.toString().padStart(2, '0')}]`;
          const text = para.sentences?.map((s: any) => s.text).join(' ') || '';
          if (text) {
            transcriptionText += `${timestamp} ${text}\n`;
          }
        });
      } else if (alternative?.words && Array.isArray(alternative.words)) {
        let currentMinute = -1;
        alternative.words.forEach((word: any) => {
          const wordMinute = Math.floor((word.start || 0) / 60);
          if (wordMinute !== currentMinute) {
            currentMinute = wordMinute;
            const seconds = Math.floor((word.start || 0) % 60);
            transcriptionText += `[${wordMinute}:${seconds.toString().padStart(2, '0')}] `;
          }
          transcriptionText += `${word.word || ''} `;
        });
        transcriptionText += '\n';
      } else if (alternative?.transcript) {
        transcriptionText = alternative.transcript;
      }
      return transcriptionText.trim();
    } catch (err: any) {
      console.error('❌ Error formatting transcription:', err.message || err);
      return '';
    }
  }

  // Extract sujets (topics) from text - AI REMOVED, using simple text analysis
  static async extractSujetsFromText(text: string): Promise<string[]> {
    // AI extraction removed - use simple keyword extraction from text
    if (!text || text.trim().length < 50) {
      return [
        'Immigration et intégration',
        'Vie quotidienne et culture',
        'Travail et carrière',
        'Éducation et formation'
      ]
    }

    // Simple keyword extraction without AI
    // Extract capitalized words and phrases that might be topics
    const words = text.split(/\s+/)
    const capitalizedWords = words
      .filter(word => word.length > 3 && /^[A-ZÀÁÂÃÄÅÆÇÈÉÊËÌÍÎÏÐÑÒÓÔÕÖØÙÚÛÜÝÞß]/.test(word))
      .map(word => word.replace(/[.,;:!?()\[\]{}"]/g, ''))
      .filter(word => word.length > 3)
      .slice(0, 8)

    // If we found some keywords, return them; otherwise return defaults
    if (capitalizedWords.length > 0) {
      return capitalizedWords.slice(0, 8)
    }

    // Return default sujets if no keywords found
    return [
      'Immigration et intégration',
      'Vie quotidienne et culture',
      'Travail et carrière',
      'Éducation et formation',
      'Santé et bien-être',
      'Voyages et tourisme',
      'Technologie et innovation',
      'Environnement et développement durable'
    ]
  }

  /**
   * Generate a random correct answer index to avoid patterns
   */
  private static getRandomCorrectAnswer(questionIndex: number): number {
    // Use question index to ensure distribution but avoid predictable patterns
    const seed = questionIndex * 7 + 3; // Simple seed based on question index
    return seed % 4; // Returns 0, 1, 2, or 3
  }

  /**
   * Generate content-based fallback questions when AI fails
   * Uses actual content structure, not hardcoded templates
   */
  private static generateContentBasedFallbackQuestions(
    content: string,
    count: number,
    questionTypes: string[],
    category: string,
    difficulty: string
  ): any[] {
    if (!content || content.trim().length < 50) {
      return [];
    }

    const questions: any[] = [];
    const sentences = content.split(/[.!?]\s+/).filter(s => s.length > 20 && s.length < 200);

    if (sentences.length === 0) {
      return [];
    }

    for (let i = 0; i < Math.min(count, sentences.length); i++) {
      const sentence = sentences[i % sentences.length].trim();
      const questionType = questionTypes[i % questionTypes.length];

      if (questionType === 'multiple-choice') {
        // Extract key information from sentence to create a question
        const words = sentence.split(/\s+/).filter(w => w.length > 3);
        if (words.length < 3) continue;

        // Create a simple comprehension question based on the sentence
        const questionText = `Selon le document, ${sentence.substring(0, 100)}...`;
        const options = [
          'Vrai',
          'Faux',
          'Non mentionné',
          'Partiellement vrai'
        ];

        questions.push({
          questionText,
          type: 'multiple-choice',
          options,
          correctAnswer: 0, // Default to first option
          explanation: `Cette question est basée sur le contenu du document.`,
          points: 1,
          category,
          level: difficulty || 'B1',
          passage: sentence.substring(0, 200) // Use sentence as passage
        });
      } else if (questionType === 'true-false') {
        questions.push({
          questionText: `Selon le document: ${sentence.substring(0, 80)}...`,
          type: 'true-false',
          options: ['Vrai', 'Faux'],
          correctAnswer: 'Vrai',
          explanation: `Vérifiez cette affirmation dans le document.`,
          points: 1,
          category,
          level: difficulty || 'B1',
          passage: sentence.substring(0, 200)
        });
      } else {
        questions.push({
          questionText: `Expliquez: ${sentence.substring(0, 80)}...`,
          type: 'short-answer',
          options: [],
          correctAnswer: 'Réponse basée sur le document',
          explanation: `Répondez en vous basant sur le contenu du document.`,
          points: 1,
          category,
          level: difficulty || 'B1',
          passage: sentence.substring(0, 200)
        });
      }
    }

    return questions;
  }

  /**
   * Generate better content-based fallback questions
   */
  private static generateContentBasedFallback(
    content: string,
    questionType: string,
    category: string,
    difficulty: string,
    questionIndex: number
  ): any {
    // Extract key phrases from content for better questions
    const sentences = content.split(/[.!?]+/).filter(s => s.trim().length > 20);
    const randomSentence = sentences[questionIndex % sentences.length] || "Le contenu étudié";

    // Generate more relevant questions based on content
    const contentKeywords = this.extractKeywords(content);
    const keyword1 = contentKeywords[questionIndex % contentKeywords.length] || "concept";
    const keyword2 = contentKeywords[(questionIndex + 1) % contentKeywords.length] || "élément";

    let questionText = "";
    let options: string[] = [];
    let correctAnswer: any = 0;

    if (questionType === "multiple-choice") {
      questionText = `Selon le contenu, quel est l'aspect principal concernant ${keyword1} ?`;
      options = [
        `${keyword1} est un élément central`,
        `${keyword2} est plus important`,
        `Aucune relation avec ${keyword1}`,
        `${keyword1} n'est pas mentionné`
      ];
      correctAnswer = this.getRandomCorrectAnswer(questionIndex);
    } else if (questionType === "true-false") {
      questionText = `Le contenu mentionne-t-il des informations sur ${keyword1} ?`;
      correctAnswer = Math.random() > 0.5 ? "true" : "false";
    } else {
      questionText = `Expliquez l'importance de ${keyword1} selon le contenu étudié.`;
      correctAnswer = `Réponse basée sur l'analyse de ${keyword1} dans le contexte du document`;
    }

    return {
      questionText,
      type: questionType,
      options,
      correctAnswer,
      explanation: `Cette question évalue la compréhension de ${keyword1} dans le contexte du document étudié.`,
      passage: null,
      points: 1,
      category: category?.toUpperCase() || 'GENERAL',
      level: difficulty || 'B1'
    };
  }

  /**
   * Remove duplicate questions based on question text similarity
   * IMPROVED: Better detection of exact and near-duplicates
   */
  private static removeDuplicateQuestions(questions: any[]): any[] {
    const seen = new Map<string, any>(); // Map to track seen questions
    const unique: any[] = [];

    for (const q of questions) {
      const questionText = (q.questionText || q.question || '').trim();
      if (!questionText || questionText.length < 10) continue;

      // Normalize question text for comparison (more aggressive)
      const normalized = questionText.toLowerCase()
        .replace(/[^\w\s]/g, '') // Remove all punctuation
        .replace(/\s+/g, ' ') // Normalize whitespace
        .trim();

      // Check for exact duplicates first
      if (seen.has(normalized)) {
        console.log(`⚠️ Exact duplicate detected: "${questionText.substring(0, 50)}..."`);
        continue; // Skip exact duplicate
      }

      // Check for near-duplicates (similar questions)
      let isDuplicate = false;
      for (const [seenText, seenQuestion] of seen.entries()) {
        // Calculate similarity using multiple methods
        const words1 = normalized.split(/\s+/).filter(w => w.length > 2);
        const words2 = seenText.split(/\s+/).filter(w => w.length > 2);

        if (words1.length === 0 || words2.length === 0) continue;

        // Method 1: Word overlap
        const commonWords = words1.filter(w => words2.includes(w));
        const wordSimilarity = commonWords.length / Math.max(words1.length, words2.length);

        // Method 2: Character sequence similarity (for very similar questions)
        const charSimilarity = this.calculateStringSimilarity(normalized, seenText);

        // Method 3: Check if one is a subset of the other
        const isSubset = words1.every(w => words2.includes(w)) || words2.every(w => words1.includes(w));

        // If >80% similar OR >90% character similarity OR one is subset, consider duplicate
        if (wordSimilarity > 0.8 || charSimilarity > 0.9 || (isSubset && wordSimilarity > 0.6)) {
          console.log(`⚠️ Near-duplicate detected (similarity: ${(wordSimilarity * 100).toFixed(0)}%): "${questionText.substring(0, 50)}..."`);
          isDuplicate = true;
          break;
        }
      }

      if (!isDuplicate) {
        seen.set(normalized, q);
        unique.push(q);
      }
    }

    console.log(`🔍 Deduplication: ${questions.length} → ${unique.length} unique questions (removed ${questions.length - unique.length} duplicates)`);
    return unique;
  }

  /**
   * Calculate string similarity (0-1 scale)
   */
  private static calculateStringSimilarity(str1: string, str2: string): number {
    const longer = str1.length > str2.length ? str1 : str2;
    const shorter = str1.length > str2.length ? str2 : str1;

    if (longer.length === 0) return 1.0;

    // Calculate Levenshtein distance (using improved implementation from Tâche 2.2)
    const distance = this.levenshteinDistance(longer, shorter);
    return (longer.length - distance) / longer.length;
  }

  // Note: Levenshtein distance implementation moved to Tâche 2.2 section (line ~2772)
  // The new implementation includes normalization and is more robust

  /**
   * Redistribute correct answers evenly across A, B, C, D to avoid patterns
   * CRITICAL: Also update ✓ symbols in option text to match the new correctAnswer index
   */
  private static redistributeCorrectAnswers(questions: any[]): any[] {
    const mcqQuestions = questions.filter(q => q.type === 'multiple-choice' && q.options && q.options.length === 4);

    if (mcqQuestions.length === 0) return questions;

    // Count current distribution
    const distribution = [0, 0, 0, 0]; // A, B, C, D
    mcqQuestions.forEach(q => {
      const answer = typeof q.correctAnswer === 'number' ? q.correctAnswer : 0;
      if (answer >= 0 && answer < 4) {
        distribution[answer]++;
      }
    });

    console.log(`📊 Current answer distribution: A=${distribution[0]}, B=${distribution[1]}, C=${distribution[2]}, D=${distribution[3]}`);

    // Calculate target distribution (as even as possible)
    const targetPerOption = Math.floor(mcqQuestions.length / 4);
    const remainder = mcqQuestions.length % 4;
    const targets = [targetPerOption, targetPerOption, targetPerOption, targetPerOption];
    for (let i = 0; i < remainder; i++) {
      targets[i]++;
    }

    // Redistribute to achieve even distribution
    const newDistribution = [0, 0, 0, 0];
    let optionIndex = 0;

    mcqQuestions.forEach((q, idx) => {
      // Find the option that needs more correct answers
      while (newDistribution[optionIndex] >= targets[optionIndex] && optionIndex < 3) {
        optionIndex++;
      }

      // Get old correct answer index
      const oldAnswer = typeof q.correctAnswer === 'number' ? q.correctAnswer : 0;

      // CRITICAL FIX: Remove ✓ from old option and add to new option
      if (q.options && Array.isArray(q.options)) {
        // Remove ✓ from all options first
        q.options = q.options.map((opt: string) => {
          if (typeof opt === 'string') {
            // Remove checkmarks and clean the option
            return opt.replace(/\s*[✓✔✅]\s*/g, '').trim();
          }
          return opt;
        });

        // Add ✓ to the new correct option
        if (q.options[optionIndex]) {
          // Ensure option has proper format (A), B), etc.)
          const cleanOption = q.options[optionIndex].replace(/^[A-D]\)\s*/i, '').trim();
          const letter = String.fromCharCode(65 + optionIndex); // A, B, C, D
          q.options[optionIndex] = `${letter}) ${cleanOption} ✓`;
        }
      }

      // Update correct answer index
      q.correctAnswer = optionIndex;
      newDistribution[optionIndex]++;

      // Rotate to next option for next question
      optionIndex = (optionIndex + 1) % 4;
    });

    console.log(`✅ Redistributed answers: A=${newDistribution[0]}, B=${newDistribution[1]}, C=${newDistribution[2]}, D=${newDistribution[3]}`);

    return questions;
  }

  /**
   * Sync ✓ symbols in option text with the correctAnswer index
   */
  private static syncCheckmarksWithCorrectAnswers(questions: any[]): any[] {
    return questions.map(q => {
      if (q.type === 'multiple-choice' && q.options && Array.isArray(q.options)) {
        const correctIndex = typeof q.correctAnswer === 'number' ? q.correctAnswer : 0;
        q.options = q.options.map((opt: string, idx: number) => {
          if (typeof opt !== 'string') return opt;
          const letter = String.fromCharCode(65 + idx);
          const text = opt.replace(/^[A-D]\)\s*/i, '').replace(/\s*[✓✔✅]\s*/g, '').trim();
          return `${letter}) ${text}${idx === correctIndex ? ' ✓' : ''}`;
        });
      }
      return q;
    });
  }

  /**
   * Calibrate difficulty of questions using IRT and content analysis
   */
  private static calibrateDifficulty(questions: any[], requestedDifficulty: string, content: string = ''): any[] {
    const { IRTService } = require('./IrtService');

    const difficultyMap: Record<string, { minWords: number; maxWords: number; complexity: number }> = {
      'easy': { minWords: 5, maxWords: 15, complexity: 0.3 },
      'medium': { minWords: 10, maxWords: 25, complexity: 0.5 },
      'hard': { minWords: 15, maxWords: 35, complexity: 0.7 },
      'expert': { minWords: 20, maxWords: 50, complexity: 0.9 }
    };

    const target = difficultyMap[requestedDifficulty] || difficultyMap['medium'];

    // Analyze content complexity
    const vocabularyComplexity = this.analyzeVocabularyComplexity(content);
    const grammaticalComplexity = this.analyzeGrammaticalComplexity(content);

    return questions.map(q => {
      if (q.type === 'multiple-choice') {
        const questionText = q.questionText || q.question || '';
        const questionLength = questionText.split(/\s+/).length;
        const passageLength = (q.passage || '').length;
        const optionLengths = (q.options || []).map((opt: string) => opt.split(/\s+/).length);
        const avgOptionLength = optionLengths.reduce((a: number, b: number) => a + b, 0) / optionLengths.length;

        // Estimate IRT difficulty from content characteristics
        const estimatedDifficulty = IRTService.estimateDifficultyFromContent(
          questionText,
          q.options || [],
          passageLength,
          vocabularyComplexity,
          grammaticalComplexity
        );

        // Set IRT parameters (will be updated with actual performance data later)
        q.irtParameters = IRTService.getDefaultParameters();
        q.irtParameters.difficulty = estimatedDifficulty;

        // Adjust difficulty based on target
        const difficultyDiff = estimatedDifficulty - target.complexity;
        if (Math.abs(difficultyDiff) > 0.5) {
          console.warn(`⚠️ Question difficulty mismatch: estimated=${estimatedDifficulty.toFixed(2)}, target=${target.complexity}`);
        }

        // Validate question complexity
        if (questionLength < target.minWords && requestedDifficulty !== 'easy') {
          console.warn(`⚠️ Question too short for ${requestedDifficulty} difficulty: ${questionLength} words`);
        }

        if (questionLength > target.maxWords && requestedDifficulty !== 'expert') {
          console.warn(`⚠️ Question too long for ${requestedDifficulty} difficulty: ${questionLength} words`);
        }
      }

      // Ensure difficulty is set
      if (!q.level) {
        const levelMap: Record<string, string> = {
          'easy': 'A2',
          'medium': 'B1',
          'hard': 'B2',
          'expert': 'C1'
        };
        q.level = levelMap[requestedDifficulty] || 'B1';
      }

      return q;
    });
  }

  /**
   * Analyze vocabulary complexity (0-1 scale)
   */
  private static analyzeVocabularyComplexity(content: string): number {
    if (!content || content.length < 50) return 0.5;

    // Count complex words (longer than 8 characters, or containing specific patterns)
    const words = content.toLowerCase().split(/\s+/);
    const complexWords = words.filter(w =>
      w.length > 8 ||
      /[àâäéèêëïîôùûüÿ]/.test(w) || // Accented characters
      /tion$|sion$|ment$|ance$|ence$/.test(w) // Complex suffixes
    ).length;

    return Math.min(1, complexWords / words.length * 3);
  }

  /**
   * Analyze grammatical complexity (0-1 scale)
   */
  private static analyzeGrammaticalComplexity(content: string): number {
    if (!content || content.length < 50) return 0.5;

    // Count complex grammatical structures
    const complexPatterns = [
      /subjonctif|conditionnel|plus-que-parfait|passé composé/g,
      /qui|que|dont|où/g, // Relative pronouns
      /bien que|malgré|afin de|pour que/g, // Complex conjunctions
      /ce qui|ce que|ce dont/g // Complex pronouns
    ];

    let complexity = 0;
    complexPatterns.forEach(pattern => {
      const matches = content.match(pattern);
      if (matches) complexity += matches.length * 0.1;
    });

    return Math.min(1, complexity);
  }

  /**
   * Improve distractor quality using sophisticated generation strategies
   */
  private static improveDistractors(questions: any[], content: string): any[] {
    const { DistractorGenerationService } = require('./DistractorGenerationService');

    return questions.map(q => {
      if (q.type === 'multiple-choice' && q.options && q.options.length === 4) {
        const correctIndex = typeof q.correctAnswer === 'number' ? q.correctAnswer : 0;
        const correctOption = q.options[correctIndex] || '';
        const correctText = correctOption.replace(/^[A-D]\)\s*/, '').replace(/\s*✓.*$/, '').trim();

        // Check if distractors need improvement
        const needsImprovement = q.options.some((opt: string, idx: number) => {
          if (idx === correctIndex) return false;
          const distractorText = opt.replace(/^[A-D]\)\s*/, '').trim();
          return distractorText.length < 10 ||
            distractorText === 'Vrai' ||
            distractorText === 'Faux' ||
            distractorText === 'Oui' ||
            distractorText === 'Non';
        });

        if (needsImprovement) {
          // Generate sophisticated distractors
          const improvedOptions = DistractorGenerationService.generateDistractors(
            correctText,
            correctIndex,
            q.questionText || q.question || '',
            q.passage || content,
            q.category || 'GENERAL',
            q.level || 'B1',
            q.options
          );

          // Assess quality
          const quality = DistractorGenerationService.assessDistractorQuality(
            improvedOptions.filter((_, idx) => idx !== correctIndex),
            correctText
          );

          if (quality.overall > 0.5) {
            q.options = improvedOptions;
            q.distractorQuality = quality;
            console.log(`✅ Improved distractors for question (quality: ${(quality.overall * 100).toFixed(0)}%)`);
          }
        } else {
          // Assess existing distractors
          const quality = DistractorGenerationService.assessDistractorQuality(
            q.options.filter((_, idx) => idx !== correctIndex),
            correctText
          );
          q.distractorQuality = quality;
        }
      }

      return q;
    });
  }

  /**
   * Enhanced content validation with semantic checks
   */
  private static enhanceContentValidation(questions: any[], content: string): any[] {
    const contentLower = content.toLowerCase();
    const contentWords = new Set(contentLower.split(/\s+/).filter(w => w.length > 3));
    const contentPhrases = content.split(/[.!?]/).filter(p => p.trim().length > 10);

    return questions.map(q => {
      const questionText = (q.questionText || q.question || '').toLowerCase();
      const questionWords = questionText.split(/\s+/).filter(w => w.length > 3);

      // Semantic relevance check
      const matchingWords = questionWords.filter(w => contentWords.has(w));
      const relevanceScore = matchingWords.length / Math.max(questionWords.length, 1);

      // Passage relevance check
      let passageRelevance = 0;
      if (q.passage) {
        const passageLower = q.passage.toLowerCase();
        const passageWords = new Set(passageLower.split(/\s+/).filter(w => w.length > 3));
        const passageMatching = questionWords.filter(w => passageWords.has(w));
        passageRelevance = passageMatching.length / Math.max(questionWords.length, 1);
      }

      // Set validation metadata
      q.validationMetadata = {
        contentRelevance: relevanceScore,
        passageRelevance: passageRelevance,
        overallRelevance: Math.max(relevanceScore, passageRelevance),
        isValid: relevanceScore >= 0.2 || passageRelevance >= 0.2
      };

      // Warn if low relevance
      if (q.validationMetadata.overallRelevance < 0.2) {
        console.warn(` Question has low content relevance: ${(q.validationMetadata.overallRelevance * 100).toFixed(0)}%`);
      }

      return q;
    });
  }

  /**
   * Generate short tutor-style reviews for student answers
   * IMPROVED VERSION - Priorité 1 implementation
   */
  static async generateStudentTutorFeedback(
    questionId: string,
    questionText: string,
    passage: string | null,
    correctAnswer: string | number,
    studentAnswer: string | number | null,
    level: string,
    taskType: 'multiple-choice' | 'essay' | 'oral' | 'fill-in-the-blank' = 'multiple-choice'
  ): Promise<string> {
    if (!questionText) {
      return JSON.stringify({
        score: null,
        feedback: 'Aucune question à évaluer.',
        advice: ''
      });
    }

    // Skip AI feedback for multiple-choice questions (they are auto-corrected)
    if (taskType === 'multiple-choice') {
      return '';
    }

    // Tâche 2.3: Distinction "non tenté" vs "tenté mais vide"
    const isNotAttempted = studentAnswer === null;
    const isEmpty = studentAnswer === '' || (typeof studentAnswer === 'string' && studentAnswer.trim() === '');

    // Tâche 2.1, 2.2, 2.3: Utiliser normalisation et similarité pour détecter si la réponse est acceptable
    let isIncorrect = true;
    let answerCheck: { isCorrect: boolean; similarity: number; reason: string } | null = null;

    if (!isNotAttempted && !isEmpty && studentAnswer !== null && studentAnswer !== '') {
      answerCheck = this.isAnswerAcceptable(String(studentAnswer), String(correctAnswer), taskType);
      isIncorrect = !answerCheck.isCorrect;
    } else {
      // Fallback pour comparaison simple si pas de réponse
      isIncorrect = isNotAttempted || isEmpty ||
        (typeof studentAnswer === 'number' && studentAnswer !== correctAnswer);
    }

    // Extract context from passage for fill-in-the-blank questions
    const extractContextFromPassage = (passageText: string | null, correctAns: string | number): string => {
      if (!passageText) return '';
      const sentences = passageText.split(/[.!?]+/).filter(s => s.trim().length > 0);
      const correctStr = String(correctAns).toLowerCase();
      for (const sentence of sentences) {
        if (sentence.toLowerCase().includes(correctStr)) {
          return sentence.trim();
        }
      }
      return sentences[0]?.trim() || '';
    };

    // Tâche 2.5: Extraire points clés attendus de la question/passage
    const extractKeyPoints = (questionText: string, passageText: string | null): string[] => {
      const keyPoints: string[] = [];

      // Extraire mots-clés de la question (mots importants, questions directes)
      const questionKeywords = questionText
        .toLowerCase()
        .match(/(?:pourquoi|comment|quand|où|qui|quoi|expliquez|décrivez|analysez|comparez|définissez)\s+([^?]+)/g);

      if (questionKeywords) {
        questionKeywords.forEach(kw => {
          const cleaned = kw.replace(/^(pourquoi|comment|quand|où|qui|quoi|expliquez|décrivez|analysez|comparez|définissez)\s+/i, '').trim();
          if (cleaned.length > 10 && cleaned.length < 100) {
            keyPoints.push(cleaned);
          }
        });
      }

      // Extraire idées principales du passage (premières phrases de chaque paragraphe)
      if (passageText) {
        const paragraphs = passageText.split(/\n\n+/).filter(p => p.trim().length > 0);
        paragraphs.slice(0, 3).forEach(para => {
          const firstSentence = para.split(/[.!?]+/)[0]?.trim();
          if (firstSentence && firstSentence.length > 20 && firstSentence.length < 150) {
            keyPoints.push(firstSentence);
          }
        });
      }

      return keyPoints.slice(0, 5); // Limiter à 5 points clés
    };

    let taskInstructions = '';
    let examples = '';

    // Tâche 1.1 & 2.4: Prompts avec exemples concrets et critères détaillés
    if (taskType === 'essay') {
      taskInstructions = `
      TYPE DE QUESTION : Expression écrite (essay) - Évaluation selon la GRILLE TCF CANADA 2026 OFFICIELLE
      
      SYSTÈME DE NOTATION TCF CANADA 2026 (Total: 10 points / 20 points TCF → converti en /10) :
      
      GRILLE ANALYTIQUE À 6 CRITÈRES PONDÉRÉS (nouvelle grille 2026) :
      
         A. COHÉRENCE ET COHESION (22% = 0-2.2 points sur 10) :
            - Structure logique : introduction avec thèse, développement organisé, conclusion synthétique
            - Connecteurs logiques VARIÉS (minimum 8-10 différents : d'abord, ensuite, en outre, néanmoins, par conséquent, c'est pourquoi, en définitive...)
            - Pas de répétition abusive du même connecteur
            - 2.2 pts : Flux parfait, transitions naturelles
            - 1.5 pt : Structure présente mais connecteurs limités ou répétitifs
            - 0.8 pt : Structure identifiable mais chaotique, manque de liens logiques
            - 0 pt : Aucune cohérence entre les idées
      
         B. RICHESSE DE LA LANGUE (20% = 0-2.0 points sur 10) :
            - Vocabulaire varié et précis, évite les répétitions
            - Expressions idiomatiques et tournures élégantes
            - Champs lexicaux riches (synonymes, nuances)
            - 2.0 pts : Vocabulaire sophistiqué, expressions variées, registre soutenu
            - 1.3 pt : Vocabulaire correct mais quelques répétitions
            - 0.6 pt : Vocabulaire limité, répétitions fréquentes (ex: "très" utilisé 5+ fois)
            - 0 pt : Vocabulaire pauvre, inapproprié
      
         C. SYNTAXE ET GRAMMAIRE (18% = 0-1.8 points sur 10) :
            - Accords corrects (sujet-verbe, adjectifs, participes passés avec être/avoir)
            - Conjugaisons précises (temps adaptés : présent, passé composé, imparfait, futur, conditionnel)
            - Constructions syntaxiques variées (phrases complexes, subordonnées)
            - 1.8 pts : Syntaxe fluide, constructions complexes réussies, 0-2 fautes d'accord
            - 1.2 pt : Quelques erreurs d'accord (3-5 fautes) mais compréhensible
            - 0.6 pt : Nombreuses fautes syntaxiques (6+ fautes) affectant la clarté
            - 0 pt : Phrases incompréhensibles, syntaxe chaotique
      
         D. ORTHOGRAPHE (12% = 0-1.2 points sur 10) - Attention : moins important qu'avant :
            - Orthographe d'usage (accents, cédilles)
            - Orthographe grammaticale (accords, pluriels)
            - 1.2 pts : Orthographe quasi-parfaite (1-2 fautes max)
            - 0.8 pt : Quelques fautes (3-5) mais ne nuisent pas à la compréhension
            - 0.4 pt : Fautes nombreuses (6-10) dont confusions a/à, et/est, ces/ses
            - 0 pt : Fautes majeures rendant le texte illisible (10+ fautes)
            - IMPORTANT : Une faute sur "a/à" ou "ces/ses" = grave (change le sens)
            - Une faute d'accent sur "où" = moins grave
      
         E. PERTINENCE ARGUMENTATIVE (8% = 0-0.8 points sur 10) - NOUVEAU CRITÈRE 2026 :
            - Arguments reflétant les valeurs canadiennes : pragmatisme, nuance, équilibre, multiculturalisme
            - Pas d'arguments radicaux ou manichéens
            - Montrer la nuance : reconnaître les avantages ET les inconvénients
            - 0.8 pt : Arguments nuancés, équilibrés, avec compréhension des enjeux multiples
            - 0.5 pt : Arguments corrects mais manquant de nuance ou unilatéraux
            - 0.2 pt : Arguments faibles, superficiels ou dogmatiques
            - 0 pt : Arguments hors sujet ou absents
            - Exemple FAIBLE : "Le télétravail est mauvais car les gens deviennent paresseux"
            - Exemple FORT : "Si le télétravail présente des défis de cohésion d'équipe, il offre aussi une flexibilité précieuse pour les parents, contribuant ainsi à une main-d'œuvre plus inclusive"
      
         F. RÉALISATION DE LA TÂCHE (20% = 0-2.0 points sur 10) :
            - Réponse complète à toutes les consignes
            - Respect du format demandé (article, lettre, essai)
            - Longueur appropriée (ni trop courte, ni trop longue)
            - 2.0 pts : Tâche parfaitement accomplie, toutes consignes respectées
            - 1.3 pt : Tâche réalisée mais quelques consignes partiellement respectées
            - 0.6 pt : Tâche partiellement réalisée, consignes importantes ignorées
            - 0 pt : Tâche non réalisée ou format totalement faux
      
      TOTAL MAXIMUM : 10 points (correspond à 20/20 TCF)
      
      STRATÉGIE TCF 2026 : Priorisez COHÉRENCE + RICHESSE avant ORTHOGRAPHE :
      - Ne perdez pas 8-10 min à vérifier l'orthographe (seulement 12%)
      - Investissez ce temps dans les CONNECTEURS LOGIQUES (22%) et ARGUMENTS NUANCÉS (8%)
      
      IMPORTANT : Évaluez comme un examinateur TCF CANADA 2026 :
      - Comptez les connecteurs logiques (minimum 8-10 différents requis pour max)
      - Vérifiez la NUANCE des arguments (pas de "c'est bon" ou "c'est mauvais" sans nuances)
      - Identifiez les fautes d'orthographe mais ne les sur-pénalisez pas (seulement 12%)
      - Pour chaque critère, citez des exemples PRECIS du texte de l'étudiant
      - Donnez des conseils ACTIONNABLES pour chaque critère faible
      `;

      examples = `
      EXEMPLES DE FEEDBACK (Grille TCF Canada 2026 officielle) :

      Exemple 1 - Réponse vide/non tentée :
      {
        "score": 0,
        "feedback": "Vous n'avez pas fourni de réponse. Pour réussir l'expression écrite TCF Canada, structurez votre texte en : 1) Introduction avec accroche + thèse claire, 2) Développement avec 2-3 arguments NUANCÉS (montrez les deux côtés), 3) Conclusion synthétique. Utilisez minimum 8-10 connecteurs logiques DIFFÉRENTS (d'abord, en outre, néanmoins, par conséquent, en définitive...).",
        "advice": "Planifiez 5 minutes : listez vos arguments avec leurs limites (nuances). Prévoyez 15 min pour rédiger, 3-4 min max pour relire l'orthographe (ce n'est plus la priorité en 2026 !). Priorisez la richesse du vocabulaire et la variété des connecteurs."
      }

      Exemple 2 - Réponse faible selon grille TCF 2026 (2.1/10) :
      {
        "score": 2.1,
        "feedback": "Note : 2.1/10 selon grille TCF Canada 2026\n\nA. COHÉRENCE/COHESION (0.5/2.2) : Structure identifiable mais chaotique. Vous utilisez 'mais' 4 fois et 'donc' 3 fois → manque de variété. Manque de transitions fluides entre les paragraphes.\n\nB. RICHESSE DE LA LANGUE (0.4/2.0) : Vocabulaire très limité. Vous répétez 'très' 6 fois, 'bien' 4 fois. Pas d'expressions idiomatiques. Exemple du texte : 'c'est très bien' → pourrait devenir 'c'est particulièrement pertinent' ou 'c'est fortement recommandé'.\n\nC. SYNTAXE/GRAMMAIRE (0.4/1.8) : 7 fautes d'accord comptées : 'les personnes travaille' (→ travaillent), 'une situation difficiles' (→ difficile). Conjugaisons globalement correctes.\n\nD. ORTHOGRAPHE (0.3/1.2) : 8 fautes dont : 'anodine' (→ anodin), 'ces situations' au lieu de 'ses situations' (confusion grave ces/ses qui change le sens).\n\nE. PERTINENCE ARGUMENTATIVE (0.2/0.8) : Arguments trop radicaux et unilatéraux. Exemple du texte : 'le télétravail est négatif' → manque de nuance. Un argument TCF 2026 doit montrer les DEUX côtés.\n\nF. RÉALISATION DE LA TÂCHE (0.3/2.0) : Tâche partiellement réalisée. Format lettre respecté mais développement insuffisant (120 mots pour 150-180 requis).",
        "advice": "1) COHÉRENCE : Créez une liste de 15 connecteurs et utilisez-en 10 différents (d'abord, ensuite, par ailleurs, cependant, néanmoins, ainsi, conséquemment, en définitive...) 2) RICHESSE : Remplacez chaque 'très' par un synonyme (particulièrement, fortement, remarquablement) 3) ARGUMENTATION : Reformulez chaque argument avec 'Certes... mais...' ou 'Si... alors...' pour montrer la nuance."
      }

      Exemple 3 - Bonne réponse selon grille TCF 2026 (7.8/10) :
      {
        "score": 7.8,
        "feedback": "Note : 7.8/10 selon grille TCF Canada 2026\n\nA. COHÉRENCE/COHESION (1.9/2.2) - Excellent ! 12 connecteurs différents utilisés : 'd'abord', 'en outre', 'toutefois', 'par conséquent', 'c'est pourquoi', 'néanmoins', 'dans cette perspective', 'ainsi', 'en définitive'... Transitions fluides entre tous les paragraphes.\n\nB. RICHESSE DE LA LANGUE (1.6/2.0) - Très bon. Vocabulaire varié : 'pragmatique', 'nuancée', 'inclusive', 'flexibilité', 'cohésion'. Quelques répétitions mineures : 'important' utilisé 3 fois → variez avec 'crucial', 'déterminant', 'essentiel'.\n\nC. SYNTAXE/GRAMMAIRE (1.5/1.8) - Bon niveau. 2-3 fautes mineures d'accord. Constructions syntaxiques variées réussies : 'Si... alors...', 'Bien que...', 'Ce qui implique que...'\n\nD. ORTHOGRAPHE (0.9/1.2) - Correct. 3-4 fautes d'accent sans gravité. Pas de confusions graves a/à ou ces/ses.\n\nE. PERTINENCE ARGUMENTATIVE (0.7/0.8) - Excellente nuance ! Exemple : 'Certes, le télétravail peut fragiliser la cohésion d'équipe, notamment pour les nouveaux employés; toutefois, il offre une flexibilité précieuse contribuant à une main-d'œuvre plus inclusive.' → Parfait équilibre des arguments.\n\nF. RÉALISATION DE LA TÂCHE (1.8/2.0) - Tâche très bien réalisée. Format lettre respecté, longueur idéale (165 mots), toutes consignes traitées.",
        "advice": "Excellent travail ! Pour atteindre 9+/10 : 1) Éliminez les 3-4 dernières fautes d'orthographe (revoyez les accents). 2) Variez les 3 répétitions de 'important'. 3) Ajoutez une expression idiomatique (ex: 'à double tranchant', 'le meilleur des deux mondes'). 4) Développez un argument avec un exemple concret canadien (multiculturalisme, équité)."
      }
      `;
    } else if (taskType === 'fill-in-the-blank') {
      // Use the already-calculated answer check to determine which example to show
      const isAnswerCorrect = answerCheck?.isCorrect || false;
      const contextExample = extractContextFromPassage(passage, correctAnswer);

      taskInstructions = `
      TYPE DE QUESTION : Complétion de mots (fill-in-the-blank)
      - Évaluez si la réponse correspond exactement au mot ou à l'expression attendue du passage
      - Acceptez les variations orthographiques mineures (accents, majuscules)
      - Score : 0 si incorrect/vide, 10 si correct
      - TOUJOURS fournir la réponse correcte dans le feedback si la réponse est incorrecte ou vide
      `;

      // Dynamic examples based on actual answer check result
      if (isAnswerCorrect) {
        examples = `
        EXEMPLE - Réponse CORRECTE (votre cas actuel) :
        {
          "score": 10,
          "feedback": "Excellente réponse ! Vous avez correctement identifié \"${correctAnswer}\" dans le passage. ${contextExample ? `Le contexte "${contextExample}" confirme que ce mot est approprié. ` : ''}Vous avez bien compris le sens de la phrase.",
          "advice": "Continuez à pratiquer la lecture attentive des passages. Identifiez les indices contextuels (articles, prépositions, accords) qui vous aident à trouver le mot correct."
        }
        `;
      } else if (isNotAttempted || isEmpty) {
        examples = `
        EXEMPLE - Réponse vide/non tentée (votre cas actuel) :
        {
          "score": 0,
          "feedback": "Vous n'avez pas fourni de réponse. La réponse attendue est \"${correctAnswer}\". ${contextExample ? `Contexte du passage : "${contextExample}". ` : ''}Ce mot/expression est essentiel pour comprendre le sens de la phrase. Relisez attentivement le passage pour identifier le mot manquant.",
          "advice": "Pour les questions de complétion, lisez d'abord la phrase complète pour comprendre le contexte. Identifiez la nature du mot manquant (nom, verbe, adjectif) et cherchez dans le passage le mot qui correspond grammaticalement et sémantiquement."
        }
        `;
      } else {
        examples = `
        EXEMPLE - Réponse incorrecte (votre cas actuel) :
        {
          "score": 0,
          "feedback": "Votre réponse \"${studentAnswer}\" est incorrecte. La réponse correcte attendue est \"${correctAnswer}\". ${contextExample ? `Dans le passage, on trouve : "${contextExample}". ` : ''}Le mot \"${correctAnswer}\" s'intègre parfaitement dans le contexte de la phrase. Vérifiez l'orthographe et le sens du mot dans le passage.",
          "advice": "Relisez la phrase complète avec votre réponse pour vérifier si elle a du sens. Comparez avec le passage original. Attention à l'orthographe exacte du mot, y compris les accents et les majuscules."
        }
        `;
      }
    } else if (taskType === 'oral') {
      taskInstructions = `
      TYPE DE QUESTION : Expression orale (oral)
      - Évaluez la fluidité (0-3), prononciation (0-3), contenu (0-2), vocabulaire (0-2)
      `;
    }

    // Build prompt with examples
    const answerStatus = isNotAttempted
      ? 'NON TENTÉE (l\'étudiant n\'a pas fourni de réponse)'
      : isEmpty
        ? 'TENTÉE MAIS VIDE (l\'étudiant a tenté mais n\'a rien écrit)'
        : isIncorrect
          ? 'INCORRECTE'
          : 'CORRECTE';

    const prompt = `
      Vous êtes un professeur TCF/TEF strict et professionnel spécialisé dans l'évaluation des tâches d'expression écrite, orale et de complétion de mots.
      ${taskInstructions}
      
      ${examples}
      
      ÉTAT DE LA RÉPONSE : ${answerStatus}
      
      Pour cette réponse spécifique, analysez :
      - Question : "${questionText}"
      - Passage : "${passage || 'Pas de passage'}"
      - Réponse correcte attendue : "${correctAnswer}"
      - Réponse de l'étudiant : ${isNotAttempted ? 'NON TENTÉE' : isEmpty ? 'TENTÉE MAIS VIDE' : `"${studentAnswer}"`}
      - Niveau attendu : ${level}
      
      IMPORTANT :
      ${taskType === 'fill-in-the-blank' && isIncorrect ? `
      - Vous DEVEZ absolument inclure la réponse correcte "${correctAnswer}" dans votre feedback
      - Extrayez le contexte du passage si disponible pour expliquer pourquoi cette réponse est correcte
      ` : ''}
      ${taskType === 'essay' ? `
      - SYSTÈME DE NOTATION OBLIGATOIRE : Grille TCF CANADA 2026 à 6 critères :
        • A. Cohérence/Cohesion (22% = 0-2.2 pts) : comptez les connecteurs logiques (min 8-10 différents)
        • B. Richesse de la langue (20% = 0-2.0 pts) : vocabulaire varié, pas de répétitions
        • C. Syntaxe/Grammaire (18% = 0-1.8 pts) : accords, conjugaisons, constructions complexes
        • D. Orthographe (12% = 0-1.2 pts) : fautes d'usage et grammaticales (moins important qu'avant !)
        • E. Pertinence argumentative (8% = 0-0.8 pts) : NUANCE obligatoire, arguments équilibrés
        • F. Réalisation de la tâche (20% = 0-2.0 pts) : consignes respectées, format adéquat
      - TOTAL : 10 points maximum (converti depuis échelle TCF 0-20)
      - Priorité TCF 2026 : Cohérence > Richesse > Grammaire > Orthographe
      - Détaillez la note POUR CHAQUE CRITÈRE (A-F) avec exemples précis du texte
      - Conseils actionnables pour chaque critère faible
      ` : ''}
      
      Fournissez un JSON valide avec :
      { "score": number (0-10), "feedback": "texte détaillé", "advice": "conseil pratique" }
    `;

    try {
      const raw = await mistralApiManager.generateWithStudentTutorKey(prompt, {
        model: process.env.MISTRAL_STUDENT_TUTOR_MODEL || 'mistral-small-latest',
        maxTokens: 800,
        temperature: 0.5
      });

      // Clean the response - remove markdown code blocks if present
      let cleanedResponse = raw.trim();
      if (cleanedResponse.startsWith('```json')) {
        cleanedResponse = cleanedResponse.replace(/^```json\s*/, '').replace(/\s*```$/, '');
      } else if (cleanedResponse.startsWith('```')) {
        cleanedResponse = cleanedResponse.replace(/^```\s*/, '').replace(/\s*```$/, '');
      }

      // Try to parse JSON
      let parsed: any;
      try {
        parsed = JSON.parse(cleanedResponse);
      } catch (parseError) {
        // If JSON parsing fails, try to extract JSON from the response
        const jsonMatch = cleanedResponse.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          parsed = JSON.parse(jsonMatch[0]);
        } else {
          throw new Error('No valid JSON found in response');
        }
      }

      // Tâche 1.3 & 2.2: Validation et enrichissement
      let feedback = parsed.feedback || '';
      let advice = parsed.advice || '';
      let score = parsed.score !== undefined && parsed.score !== null ? parsed.score : null;

      // For fill-in-the-blank: ensure correct answer is always included
      if (taskType === 'fill-in-the-blank' && isIncorrect && !feedback.includes(String(correctAnswer))) {
        const context = extractContextFromPassage(passage, correctAnswer);
        feedback = `${feedback}\n\nLa réponse correcte est : "${correctAnswer}".${context ? ` Contexte : "${context}".` : ''}`;
      }

      // Tâche 2.5 & 2.6: For essay - enrichir avec points clés et structure par critère
      if (taskType === 'essay') {
        const keyPoints = extractKeyPoints(questionText, passage);

        // Ajouter points clés attendus si pas déjà présents
        if (keyPoints.length > 0 && !feedback.toLowerCase().includes('points clés')) {
          const keyPointsText = keyPoints.map((kp, i) => `${i + 1}. ${kp}`).join('\n');
          feedback = `${feedback}\n\nPoints clés attendus dans votre réponse :\n${keyPointsText}`;
        }

        const hasStructure = feedback.toLowerCase().includes('structure') ||
          feedback.toLowerCase().includes('introduction') ||
          feedback.toLowerCase().includes('développement') ||
          feedback.toLowerCase().includes('conclusion');

        if (!hasStructure && feedback.length < 100) {
          feedback = `${feedback}\n\nStructure attendue : Introduction (présentation du sujet), Développement (2-3 arguments organisés), Conclusion (synthèse).`;
        }

        // Tâche 2.6: Vérifier si feedback est structuré par critère
        const hasStructuredFeedback = feedback.includes('STRUCTURE') ||
          feedback.includes('GRAMMAIRE') ||
          feedback.includes('VOCABULAIRE') ||
          feedback.includes('CONTENU');

        // Si pas structuré, enrichir avec structure par critère
        if (!hasStructuredFeedback && !isNotAttempted && !isEmpty) {
          // Le feedback de Mistral devrait déjà être structuré grâce au prompt amélioré
          // Mais on peut ajouter une structure si manquante
          const structureSection = feedback.includes('structure') ? '' : '\n\nSTRUCTURE : Vérifiez que votre texte comporte une introduction, un développement et une conclusion.';
          const grammarSection = feedback.includes('grammaire') || feedback.includes('accord') ? '' : '\n\nGRAMMAIRE : Vérifiez les accords (sujet-verbe, adjectifs) et les conjugaisons.';
          const vocabSection = feedback.includes('vocabulaire') ? '' : '\n\nVOCABULAIRE : Variez vos expressions et évitez les répétitions.';
          const contentSection = feedback.includes('contenu') ? '' : '\n\nCONTENU : Assurez-vous de répondre complètement à la question posée.';

          if (structureSection || grammarSection || vocabSection || contentSection) {
            feedback = `${feedback}${structureSection}${grammarSection}${vocabSection}${contentSection}`;
          }
        }

        // Validate score matches feedback quality (nouveau système 1+9)
        if (isNotAttempted || isEmpty) {
          score = 0;
        } else if (score === null) {
          // Nouveau système : 1 point de base pour tentative + points qualité
          // Si incorrect selon isAnswerAcceptable, donner 1 point (tentative seule)
          // Si correct, laisser l'AI décider (minimum 1 pour tentative)
          score = isIncorrect ? 1 : null; // null = laisser l'AI décider
        }
      }

      // Tâche 1.2 & 2.2: Fallback structuré si feedback trop générique
      if (feedback.length < 50 || feedback.includes('revoyez cette réponse') || feedback.includes('recommandation')) {
        if (taskType === 'essay') {
          feedback = `Votre réponse ${isNotAttempted ? 'n\'a pas été fournie' : isEmpty ? 'est vide' : 'nécessite des améliorations selon la grille TCF Canada 2026'}.\n\nGrille TCF 2026 (6 critères) :\nA. Cohérence/Cohesion (22%) : Introduction + thèse, 8-10 connecteurs DIFFÉRENTS, transitions fluides\nB. Richesse de la langue (20%) : Vocabulaire varié, pas de répétitions, expressions idiomatiques\nC. Syntaxe/Grammaire (18%) : Accords corrects, conjugaisons précises, phrases complexes\nD. Orthographe (12%) : Fautes d'usage/grammaticales (moins pénalisé qu'avant)\nE. Pertinence argumentative (8%) : Arguments NUANCÉS (pas radicaux), montrez les deux côtés\nF. Réalisation de la tâche (20%) : Consignes respectées, format adéquat\n\nPriorité 2026 : Cohérence > Richesse > Grammaire > Orthographe`;
          advice = 'Planifiez 5 min : listez 10 connecteurs différents à utiliser. Rédigez 15 min avec des arguments nuancés (Certes... mais...). Relisez 3-4 min max (orthographe n\'est plus prioritaire). Investissez le temps économisé dans les connecteurs et la nuance des arguments.';
          // Pas de score minimum automatique - laisser l'AI évaluer selon la grille 2026
          if (score === null) score = isNotAttempted || isEmpty ? 0 : 2.5; // 2.5/10 = évaluation neutre de base
        } else if (taskType === 'fill-in-the-blank') {
          const context = extractContextFromPassage(passage, correctAnswer);
          feedback = `La réponse attendue est : "${correctAnswer}".${context ? ` Contexte du passage : "${context}".` : ''} ${isNotAttempted ? 'Vous n\'avez pas fourni de réponse.' : isEmpty ? 'Votre réponse est vide.' : `Votre réponse "${studentAnswer}" est incorrecte.`}`;
          advice = 'Relisez attentivement le passage et la phrase complète. Identifiez le type de mot manquant (nom, verbe, adjectif) et cherchez dans le passage.';
          if (score === null) score = 0;
        }
      }

      return JSON.stringify({
        score: score,
        feedback: feedback,
        advice: advice
      });
    } catch (error: any) {
      logger.warn('Unable to generate student tutor feedback:', error?.message || error);

      // Tâche 1.2 & 2.2: Fallback structuré
      if (taskType === 'essay') {
        const fallbackFeedback = isNotAttempted || isEmpty
          ? `Vous n'avez pas fourni de réponse. Grille TCF Canada 2026 : Structurez votre texte avec 1) Introduction + thèse, 2) Développement avec 8-10 connecteurs DIFFÉRENTS et arguments NUANCÉS (montrez les deux côtés), 3) Conclusion synthétique. Priorité : Cohérence (22%) > Richesse vocabulaire (20%) > Grammaire (18%) > Orthographe (12%).`
          : `Votre réponse nécessite des améliorations selon la grille TCF Canada 2026. Points clés : A) Utilisez minimum 8-10 connecteurs logiques DIFFÉRENTS (d'abord, en outre, néanmoins, par conséquent...), B) Arguments NUANCÉS (pas radicaux, montrez les deux côtés), C) Vocabulaire varié sans répétitions, D) Orthographe moins prioritaire qu'avant (seulement 12%).`;

        return JSON.stringify({
          // TCF 2026 : évaluation selon grille analytique 6 critères
          score: isNotAttempted || isEmpty ? 0 : 3.0, // 3/10 = tentative faible mais présente
          feedback: fallbackFeedback,
          advice: 'Planifiez 5 min : listez 10 connecteurs différents. Rédigez 15 min avec structure claire et arguments nuancés. Relisez 3-4 min max. Investissez le temps économisé sur l\'orthographe dans les connecteurs et la nuance.'
        });
      } else if (taskType === 'fill-in-the-blank') {
        const context = extractContextFromPassage(passage, correctAnswer);
        const fallbackFeedback = isNotAttempted
          ? `Vous n'avez pas fourni de réponse. La réponse correcte est : "${correctAnswer}".${context ? ` Contexte : "${context}".` : ''}`
          : isEmpty
            ? `Votre réponse est vide. La réponse correcte est : "${correctAnswer}".${context ? ` Contexte : "${context}".` : ''}`
            : `Votre réponse "${studentAnswer}" est incorrecte. La réponse correcte est : "${correctAnswer}".${context ? ` Contexte : "${context}".` : ''}`;

        return JSON.stringify({
          score: 0,
          feedback: fallbackFeedback,
          advice: 'Relisez attentivement le passage et la phrase complète. Identifiez le type de mot manquant et cherchez dans le passage.'
        });
      }

      return JSON.stringify({
        score: null,
        feedback: 'Le tuteur recommande de revoir cette réponse.',
        advice: ''
      });
    }
  }

  /**
   * Tâche 2.1: Normalisation avancée des réponses
   * Normalise accents, ponctuation, espaces pour tolérer variations mineures
   */
  private static normalizeAnswer(answer: string): string {
    if (!answer || typeof answer !== 'string') return '';

    return answer
      // Normaliser accents
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '') // Supprimer diacritiques
      // Normaliser apostrophes et guillemets
      .replace(/[''`]/g, "'")
      .replace(/[""]/g, '"')
      // Normaliser espaces
      .replace(/\s+/g, ' ')
      .trim()
      // Normaliser casse
      .toLowerCase();
  }

  /**
   * Tâche 2.2: Distance de Levenshtein pour similarité de chaînes
   * Calcule la distance entre deux chaînes (nombre de modifications nécessaires)
   */
  private static levenshteinDistance(str1: string, str2: string): number {
    const normalized1 = this.normalizeAnswer(str1);
    const normalized2 = this.normalizeAnswer(str2);

    const len1 = normalized1.length;
    const len2 = normalized2.length;

    // Créer matrice de distances
    const matrix: number[][] = Array(len1 + 1)
      .fill(null)
      .map(() => Array(len2 + 1).fill(0));

    // Initialiser première ligne et colonne
    for (let i = 0; i <= len1; i++) matrix[i][0] = i;
    for (let j = 0; j <= len2; j++) matrix[0][j] = j;

    // Calculer distances
    for (let i = 1; i <= len1; i++) {
      for (let j = 1; j <= len2; j++) {
        const cost = normalized1[i - 1] === normalized2[j - 1] ? 0 : 1;
        matrix[i][j] = Math.min(
          matrix[i - 1][j] + 1,      // Suppression
          matrix[i][j - 1] + 1,      // Insertion
          matrix[i - 1][j - 1] + cost // Substitution
        );
      }
    }

    return matrix[len1][len2];
  }

  /**
   * Tâche 2.2: Calculer similarité entre deux réponses (0-1)
   * Retourne un score de similarité basé sur Levenshtein
   */
  private static calculateSimilarity(str1: string, str2: string): number {
    const normalized1 = this.normalizeAnswer(str1);
    const normalized2 = this.normalizeAnswer(str2);

    if (normalized1 === normalized2) return 1.0;
    if (normalized1.length === 0 || normalized2.length === 0) return 0.0;

    const maxLen = Math.max(normalized1.length, normalized2.length);
    const distance = this.levenshteinDistance(normalized1, normalized2);

    // Similarité = 1 - (distance / maxLen)
    return Math.max(0, 1 - (distance / maxLen));
  }

  /**
   * Tâche 2.3: Dictionnaire de synonymes communs pour complétions
   */
  private static getSynonyms(word: string): string[] {
    const synonymMap: Record<string, string[]> = {
      // Verbes courants
      'faire': ['effectuer', 'réaliser', 'accomplir'],
      'dire': ['affirmer', 'déclarer', 'préciser', 'mentionner'],
      'voir': ['observer', 'constater', 'remarquer', 'apercevoir'],
      'aller': ['se rendre', 'se diriger', 'partir'],
      'avoir': ['posséder', 'détenir'],
      'être': ['exister', 'se trouver'],
      'pouvoir': ['être capable', 'avoir la possibilité'],
      'devoir': ['être obligé', 'avoir l\'obligation'],
      'vouloir': ['souhaiter', 'désirer'],

      // Noms courants
      'personne': ['individu', 'être humain'],
      'chose': ['objet', 'élément'],
      'lieu': ['endroit', 'emplacement', 'site'],
      'temps': ['moment', 'période', 'durée'],
      'jour': ['journée', 'date'],
      'année': ['an'],
      'pays': ['nation', 'état'],
      'ville': ['cité', 'municipalité'],
      'maison': ['habitation', 'logement', 'résidence'],
      'travail': ['emploi', 'activité professionnelle'],

      // Adjectifs courants
      'grand': ['important', 'considérable', 'vaste'],
      'petit': ['modeste', 'réduit', 'minuscule'],
      'bon': ['excellent', 'valable', 'approprié'],
      'mauvais': ['négatif', 'défavorable', 'inapproprié'],
      'nouveau': ['récent', 'moderne', 'actuel'],
      'ancien': ['vieux', 'passé', 'traditionnel'],
      'jeune': ['nouveau', 'récent'],
      'vieux': ['ancien', 'âgé'],

      // Adverbes
      'beaucoup': ['énormément', 'considérablement'],
      'peu': ['légèrement', 'faiblement'],
      'toujours': ['constamment', 'sans cesse'],
      'jamais': ['en aucun cas', 'à aucun moment'],
      'souvent': ['fréquemment', 'régulièrement'],
      'parfois': ['quelquefois', 'de temps en temps'],

      // Connecteurs
      'mais': ['cependant', 'néanmoins', 'toutefois'],
      'donc': ['par conséquent', 'ainsi', 'en conséquence'],
      'car': ['parce que', 'étant donné que'],
      'parce que': ['car', 'étant donné que'],
      'alors': ['donc', 'par conséquent'],
      'ensuite': ['puis', 'après', 'par la suite'],
      'd\'abord': ['premièrement', 'en premier'],
      'enfin': ['finalement', 'pour terminer']
    };

    const normalized = this.normalizeAnswer(word);
    return synonymMap[normalized] || [];
  }

  /**
   * Tâche 2.2 & 2.3: Vérifier si une réponse est acceptable (avec tolérance)
   * Utilise normalisation, similarité et synonymes
   */
  private static isAnswerAcceptable(
    studentAnswer: string,
    correctAnswer: string,
    taskType: 'fill-in-the-blank' | 'essay' | 'oral' | 'multiple-choice'
  ): { isCorrect: boolean; similarity: number; reason: string } {
    if (taskType === 'multiple-choice') {
      // Pour QCM, comparaison stricte
      const normalized = this.normalizeAnswer(String(studentAnswer));
      const normalizedCorrect = this.normalizeAnswer(String(correctAnswer));
      return {
        isCorrect: normalized === normalizedCorrect,
        similarity: normalized === normalizedCorrect ? 1.0 : 0.0,
        reason: normalized === normalizedCorrect ? 'Exact match' : 'No match'
      };
    }

    if (taskType === 'fill-in-the-blank') {
      const normalizedStudent = this.normalizeAnswer(String(studentAnswer));
      const normalizedCorrect = this.normalizeAnswer(String(correctAnswer));

      // Exact match après normalisation
      if (normalizedStudent === normalizedCorrect) {
        return { isCorrect: true, similarity: 1.0, reason: 'Exact match (normalized)' };
      }

      // Vérifier similarité (≥85% = acceptable)
      const similarity = this.calculateSimilarity(normalizedStudent, normalizedCorrect);
      if (similarity >= 0.85) {
        return { isCorrect: true, similarity, reason: `High similarity (${Math.round(similarity * 100)}%)` };
      }

      // Vérifier synonymes
      const synonyms = this.getSynonyms(normalizedCorrect);
      for (const synonym of synonyms) {
        const normalizedSynonym = this.normalizeAnswer(synonym);
        if (normalizedStudent === normalizedSynonym) {
          return { isCorrect: true, similarity: 0.9, reason: `Accepted synonym: ${synonym}` };
        }
        const synonymSimilarity = this.calculateSimilarity(normalizedStudent, normalizedSynonym);
        if (synonymSimilarity >= 0.85) {
          return { isCorrect: true, similarity: synonymSimilarity, reason: `Similar to accepted synonym: ${synonym}` };
        }
      }

      return { isCorrect: false, similarity, reason: `Low similarity (${Math.round(similarity * 100)}%)` };
    }

    // Pour essay/oral, on laisse Mistral évaluer
    return { isCorrect: false, similarity: 0, reason: 'Requires AI evaluation' };
  }

  /**
   * Extract keywords from content for better question generation
   */
  private static extractKeywords(content: string): string[] {
    // Simple keyword extraction - remove common words and get meaningful terms
    const commonWords = ['le', 'la', 'les', 'un', 'une', 'des', 'de', 'du', 'et', 'ou', 'mais', 'donc', 'car', 'ni', 'or'];
    const words = content.toLowerCase()
      .replace(/[^\w\s]/g, ' ')
      .split(/\s+/)
      .filter(word => word.length > 3 && !commonWords.includes(word));

    // Get unique words and return first 20
    const uniqueWords = [...new Set(words)];
    return uniqueWords.slice(0, 20);
  }
}
