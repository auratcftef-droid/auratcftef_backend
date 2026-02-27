/**
 * Sophisticated Distractor Generation Service
 * Creates plausible, challenging distractors using semantic analysis and common misconceptions
 */

export interface DistractorStrategy {
  type: 'semantic' | 'opposite' | 'related' | 'common_mistake' | 'partial' | 'contextual';
  weight: number; // How often to use this strategy (0-1)
}

export class DistractorGenerationService {
  /**
   * Generate sophisticated distractors for a multiple-choice question
   */
  static generateDistractors(
    correctAnswer: string,
    correctIndex: number,
    questionText: string,
    passage: string | null,
    category: string,
    level: string,
    allOptions: string[] = []
  ): string[] {
    // Extract key concepts from question and passage
    const context = this.extractContext(questionText, passage);
    const correctAnswerClean = this.cleanOption(correctAnswer);
    
    // Generate distractors using multiple strategies
    const distractors: string[] = [];
    const usedTexts = new Set<string>([correctAnswerClean.toLowerCase()]);

    // Strategy 1: Semantic similarity (related but incorrect)
    const semanticDistractors = this.generateSemanticDistractors(
      correctAnswerClean,
      context,
      category,
      level
    );
    semanticDistractors.forEach(d => {
      if (distractors.length < 3 && !usedTexts.has(d.toLowerCase())) {
        distractors.push(d);
        usedTexts.add(d.toLowerCase());
      }
    });

    // Strategy 2: Common mistakes (grammar/vocabulary errors)
    if (distractors.length < 3) {
      const mistakeDistractors = this.generateCommonMistakeDistractors(
        correctAnswerClean,
        context,
        category
      );
      mistakeDistractors.forEach(d => {
        if (distractors.length < 3 && !usedTexts.has(d.toLowerCase())) {
          distractors.push(d);
          usedTexts.add(d.toLowerCase());
        }
      });
    }

    // Strategy 3: Opposite or contrasting concepts
    if (distractors.length < 3) {
      const oppositeDistractors = this.generateOppositeDistractors(
        correctAnswerClean,
        context
      );
      oppositeDistractors.forEach(d => {
        if (distractors.length < 3 && !usedTexts.has(d.toLowerCase())) {
          distractors.push(d);
          usedTexts.add(d.toLowerCase());
        }
      });
    }

    // Strategy 4: Partial truth (contains some correct elements but wrong overall)
    if (distractors.length < 3) {
      const partialDistractors = this.generatePartialTruthDistractors(
        correctAnswerClean,
        context
      );
      partialDistractors.forEach(d => {
        if (distractors.length < 3 && !usedTexts.has(d.toLowerCase())) {
          distractors.push(d);
          usedTexts.add(d.toLowerCase());
        }
      });
    }

    // Strategy 5: Contextual distractors (plausible in context but incorrect)
    if (distractors.length < 3) {
      const contextualDistractors = this.generateContextualDistractors(
        correctAnswerClean,
        context,
        passage
      );
      contextualDistractors.forEach(d => {
        if (distractors.length < 3 && !usedTexts.has(d.toLowerCase())) {
          distractors.push(d);
          usedTexts.add(d.toLowerCase());
        }
      });
    }

    // Ensure we have exactly 3 distractors
    while (distractors.length < 3) {
      const fallback = this.generateFallbackDistractor(
        correctAnswerClean,
        context,
        distractors.length
      );
      if (!usedTexts.has(fallback.toLowerCase())) {
        distractors.push(fallback);
        usedTexts.add(fallback.toLowerCase());
      } else {
        break; // Avoid infinite loop
      }
    }

    // Build final options array with correct answer in the right position
    const finalOptions: string[] = [];
    for (let i = 0; i < 4; i++) {
      if (i === correctIndex) {
        finalOptions.push(correctAnswer);
      } else {
        const distractorIndex = i < correctIndex ? i : i - 1;
        if (distractors[distractorIndex]) {
          finalOptions.push(distractors[distractorIndex]);
        } else {
          // Fallback if we don't have enough distractors
          finalOptions.push(this.generateFallbackDistractor(correctAnswerClean, context, distractorIndex));
        }
      }
    }

    return finalOptions;
  }

  /**
   * Extract context from question and passage
   */
  private static extractContext(questionText: string, passage: string | null): {
    keywords: string[];
    topic: string;
    domain: string;
  } {
    const combinedText = `${questionText} ${passage || ''}`.toLowerCase();
    
    // Extract keywords (words longer than 4 characters, excluding common words)
    const commonWords = new Set(['dans', 'pour', 'avec', 'sans', 'sous', 'sur', 'cette', 'cette', 'comme', 'mais', 'donc', 'alors']);
    const words = combinedText.split(/\s+/)
      .filter(w => w.length > 4 && !commonWords.has(w))
      .slice(0, 10);

    // Determine topic (simplified)
    let topic = 'general';
    if (combinedText.includes('grammaire') || combinedText.includes('conjugaison') || combinedText.includes('accord')) {
      topic = 'grammar';
    } else if (combinedText.includes('vocabulaire') || combinedText.includes('synonyme') || combinedText.includes('définition')) {
      topic = 'vocabulary';
    } else if (combinedText.includes('compréhension') || combinedText.includes('passage') || combinedText.includes('texte')) {
      topic = 'reading';
    }

    return {
      keywords: words,
      topic,
      domain: 'french_language'
    };
  }

  /**
   * Generate semantic distractors (related concepts)
   */
  private static generateSemanticDistractors(
    correctAnswer: string,
    context: any,
    category: string,
    level: string
  ): string[] {
    const distractors: string[] = [];
    const answerLower = correctAnswer.toLowerCase();

    // For vocabulary questions
    if (category === 'vocabulary' || context.topic === 'vocabulary') {
      // Generate related but incorrect words
      if (answerLower.includes('synonyme') || answerLower.includes('similaire')) {
        distractors.push('Un mot de sens proche mais pas exactement identique');
        distractors.push('Un antonyme');
      } else {
        distractors.push('Un mot de la même famille mais avec un sens différent');
        distractors.push('Un mot phonétiquement similaire mais sémantiquement différent');
      }
    }

    // For grammar questions
    if (category === 'grammar' || context.topic === 'grammar') {
      if (answerLower.includes('présent') || answerLower.includes('temps')) {
        distractors.push('Un autre temps verbal incorrect');
        distractors.push('Une forme verbale incorrecte');
      } else if (answerLower.includes('accord') || answerLower.includes('genre')) {
        distractors.push('Un accord incorrect');
        distractors.push('Une forme non accordée');
      }
    }

    // Generic semantic distractors
    if (distractors.length === 0) {
      distractors.push('Une réponse partiellement correcte mais incomplète');
      distractors.push('Un concept lié mais différent');
    }

    return distractors;
  }

  /**
   * Generate common mistake distractors
   */
  private static generateCommonMistakeDistractors(
    correctAnswer: string,
    context: any,
    category: string
  ): string[] {
    const distractors: string[] = [];

    // Common French mistakes
    if (category === 'grammar') {
      distractors.push('Une erreur fréquente de conjugaison');
      distractors.push('Une forme incorrecte souvent utilisée par erreur');
      distractors.push('Un accord grammatical incorrect');
    } else if (category === 'vocabulary') {
      distractors.push('Un faux ami (mot similaire en anglais mais sens différent)');
      distractors.push('Une confusion fréquente entre deux mots');
    }

    return distractors;
  }

  /**
   * Generate opposite distractors
   */
  private static generateOppositeDistractors(
    correctAnswer: string,
    context: any
  ): string[] {
    const distractors: string[] = [];
    const answerLower = correctAnswer.toLowerCase();

    // Antonyms
    const antonymPairs: Record<string, string> = {
      'vrai': 'Faux',
      'faux': 'Vrai',
      'oui': 'Non',
      'non': 'Oui',
      'facile': 'Difficile',
      'difficile': 'Facile',
      'grand': 'Petit',
      'petit': 'Grand',
      'beaucoup': 'Peu',
      'peu': 'Beaucoup'
    };

    for (const [key, value] of Object.entries(antonymPairs)) {
      if (answerLower.includes(key)) {
        distractors.push(value);
        break;
      }
    }

    return distractors;
  }

  /**
   * Generate partial truth distractors
   */
  private static generatePartialTruthDistractors(
    correctAnswer: string,
    context: any
  ): string[] {
    const distractors: string[] = [];

    // Create distractors that contain some correct elements
    if (correctAnswer.length > 20) {
      // Take part of the correct answer and modify it
      const words = correctAnswer.split(/\s+/);
      if (words.length > 2) {
        distractors.push(words.slice(0, Math.floor(words.length / 2)).join(' ') + ' mais avec une conclusion incorrecte');
      }
    }

    distractors.push('Une réponse qui contient un élément correct mais qui est globalement fausse');
    
    return distractors;
  }

  /**
   * Generate contextual distractors
   */
  private static generateContextualDistractors(
    correctAnswer: string,
    context: any,
    passage: string | null
  ): string[] {
    const distractors: string[] = [];

    if (passage) {
      // Extract plausible but incorrect information from passage
      const passageWords = passage.split(/\s+/).filter(w => w.length > 4);
      if (passageWords.length > 5) {
        const randomWords = passageWords.slice(0, 3).join(' ');
        distractors.push(`Une information mentionnée dans le texte mais non pertinente: ${randomWords}`);
      }
    }

    distractors.push('Une réponse plausible dans le contexte mais incorrecte');
    
    return distractors;
  }

  /**
   * Generate fallback distractor
   */
  private static generateFallbackDistractor(
    correctAnswer: string,
    context: any,
    index: number
  ): string {
    const fallbacks = [
      'Une réponse incorrecte',
      'Une option non pertinente',
      'Une réponse qui ne correspond pas à la question'
    ];
    return fallbacks[index % fallbacks.length];
  }

  /**
   * Clean option text (remove A), B), etc. and checkmarks)
   */
  private static cleanOption(option: string): string {
    return option
      .replace(/^[A-D]\)\s*/i, '')
      .replace(/\s*[✓✔✅].*$/, '')
      .trim();
  }

  /**
   * Assess distractor quality
   */
  static assessDistractorQuality(
    distractors: string[],
    correctAnswer: string
  ): {
    averageLength: number;
    plausibility: number; // 0-1 scale
    variety: number; // 0-1 scale
    overall: number; // 0-1 scale
  } {
    const cleanDistractors = distractors.map(d => this.cleanOption(d));
    const cleanCorrect = this.cleanOption(correctAnswer);

    // Average length
    const averageLength = cleanDistractors.reduce((sum, d) => sum + d.length, 0) / cleanDistractors.length;

    // Plausibility (based on length similarity and content)
    const correctLength = cleanCorrect.length;
    const lengthSimilarity = cleanDistractors.map(d => {
      const diff = Math.abs(d.length - correctLength);
      return 1 - (diff / Math.max(correctLength, d.length));
    }).reduce((a, b) => a + b, 0) / cleanDistractors.length;

    // Variety (how different distractors are from each other)
    let variety = 0;
    for (let i = 0; i < cleanDistractors.length; i++) {
      for (let j = i + 1; j < cleanDistractors.length; j++) {
        const similarity = this.calculateSimilarity(cleanDistractors[i], cleanDistractors[j]);
        variety += 1 - similarity;
      }
    }
    variety = variety / (cleanDistractors.length * (cleanDistractors.length - 1) / 2);

    // Overall quality
    const overall = (lengthSimilarity * 0.4 + variety * 0.6);

    return {
      averageLength,
      plausibility: lengthSimilarity,
      variety,
      overall
    };
  }

  /**
   * Calculate simple text similarity
   */
  private static calculateSimilarity(text1: string, text2: string): number {
    const words1 = new Set(text1.toLowerCase().split(/\s+/));
    const words2 = new Set(text2.toLowerCase().split(/\s+/));
    const intersection = new Set([...words1].filter(x => words2.has(x)));
    const union = new Set([...words1, ...words2]);
    return intersection.size / union.size;
  }
}

