/**
 * Item Response Theory (IRT) Service
 * Implements 3PL (3-Parameter Logistic) model for question difficulty calibration
 */

export interface IRTParameters {
  difficulty: number;      // b: Difficulty parameter (-3 to +3, 0 = medium)
  discrimination: number;  // a: Discrimination parameter (0.5 to 2.5, higher = better)
  guessing: number;        // c: Guessing parameter (0 to 0.25, typically 0.25 for 4-option MCQ)
}

export interface QuestionPerformance {
  questionId: string;
  totalAttempts: number;
  correctAttempts: number;
  pValue: number;          // Proportion correct (0 to 1)
  discriminationIndex: number; // Point-biserial correlation
  distractorAnalysis: DistractorStats[];
  irtParameters: IRTParameters;
  lastUpdated: Date;
}

export interface DistractorStats {
  optionIndex: number;
  optionText: string;
  selectionCount: number;
  selectionRate: number;  // Percentage of students who selected this
  effectiveness: number;   // How well it distracts (higher = better distractor)
}

export class IRTService {
  /**
   * Calculate IRT parameters using 3PL model
   * Based on student performance data
   */
  static calculateIRTParameters(
    correctCount: number,
    totalAttempts: number,
    abilityScores: number[], // Student ability scores when they attempted
    correctAnswers: boolean[] // Whether each student got it correct
  ): IRTParameters {
    if (totalAttempts === 0) {
      return this.getDefaultParameters();
    }

    // P-value: proportion of students who answered correctly
    const pValue = correctCount / totalAttempts;

    // Difficulty (b): Inverse of p-value, normalized to -3 to +3
    // Lower p-value = harder question = higher difficulty parameter
    const difficulty = this.pValueToDifficulty(pValue);

    // Discrimination (a): Point-biserial correlation between item score and total score
    // Higher correlation = better discrimination
    const discrimination = this.calculateDiscrimination(
      abilityScores,
      correctAnswers
    );

    // Guessing (c): For 4-option MCQ, typically 0.25 (25% chance of guessing)
    // Can be adjusted based on actual guessing behavior
    const guessing = this.estimateGuessing(correctCount, totalAttempts, pValue);

    return {
      difficulty: this.constrainDifficulty(difficulty),
      discrimination: this.constrainDiscrimination(discrimination),
      guessing: this.constrainGuessing(guessing)
    };
  }

  /**
   * Convert p-value to difficulty parameter
   */
  private static pValueToDifficulty(pValue: number): number {
    // P-value of 0.5 = difficulty 0 (medium)
    // P-value of 0.9 = difficulty -2 (easy)
    // P-value of 0.1 = difficulty +2 (hard)
    if (pValue >= 0.95) return -3.0;
    if (pValue >= 0.85) return -2.0;
    if (pValue >= 0.75) return -1.5;
    if (pValue >= 0.65) return -1.0;
    if (pValue >= 0.55) return -0.5;
    if (pValue >= 0.45) return 0.0;
    if (pValue >= 0.35) return 0.5;
    if (pValue >= 0.25) return 1.0;
    if (pValue >= 0.15) return 1.5;
    if (pValue >= 0.05) return 2.0;
    return 3.0;
  }

  /**
   * Calculate discrimination index (point-biserial correlation)
   */
  private static calculateDiscrimination(
    abilityScores: number[],
    correctAnswers: boolean[]
  ): number {
    if (abilityScores.length === 0 || abilityScores.length !== correctAnswers.length) {
      return 1.0; // Default moderate discrimination
    }

    // Calculate correlation between ability and correctness
    const n = abilityScores.length;
    const meanAbility = abilityScores.reduce((a, b) => a + b, 0) / n;
    const meanCorrect = correctAnswers.filter(c => c).length / n;

    let numerator = 0;
    let sumSqAbility = 0;
    let sumSqCorrect = 0;

    for (let i = 0; i < n; i++) {
      const abilityDiff = abilityScores[i] - meanAbility;
      const correctDiff = (correctAnswers[i] ? 1 : 0) - meanCorrect;
      numerator += abilityDiff * correctDiff;
      sumSqAbility += abilityDiff * abilityDiff;
      sumSqCorrect += correctDiff * correctDiff;
    }

    const denominator = Math.sqrt(sumSqAbility * sumSqCorrect);
    if (denominator === 0) return 1.0;

    const correlation = numerator / denominator;
    return correlation;
  }

  /**
   * Estimate guessing parameter
   */
  private static estimateGuessing(
    correctCount: number,
    totalAttempts: number,
    pValue: number
  ): number {
    // For very easy questions (p > 0.9), guessing is low
    // For very hard questions (p < 0.3), guessing might be higher
    // Default to 0.25 for 4-option MCQ
    if (pValue > 0.9) return 0.1;
    if (pValue < 0.3) return 0.3;
    return 0.25;
  }

  /**
   * Calculate probability of correct response using 3PL model
   * P(θ) = c + (1-c) / (1 + exp(-a(θ - b)))
   * where:
   *   θ = student ability
   *   a = discrimination
   *   b = difficulty
   *   c = guessing
   */
  static calculateProbability(
    studentAbility: number,
    irtParams: IRTParameters
  ): number {
    const { difficulty, discrimination, guessing } = irtParams;
    const exponent = -discrimination * (studentAbility - difficulty);
    const denominator = 1 + Math.exp(exponent);
    return guessing + (1 - guessing) / denominator;
  }

  /**
   * Calculate discrimination index for a question
   */
  static calculateDiscriminationIndex(
    correctAnswers: boolean[],
    totalScores: number[] // Total test scores for each student
  ): number {
    if (correctAnswers.length !== totalScores.length || correctAnswers.length === 0) {
      return 0.5; // Default moderate discrimination
    }

    // Point-biserial correlation
    const itemScores = correctAnswers.map(c => c ? 1 : 0);
    const meanItem = itemScores.reduce((a, b) => a + b, 0) / itemScores.length;
    const meanTotal = totalScores.reduce((a, b) => a + b, 0) / totalScores.length;

    let numerator = 0;
    let sumSqItem = 0;
    let sumSqTotal = 0;

    for (let i = 0; i < itemScores.length; i++) {
      const itemDiff = itemScores[i] - meanItem;
      const totalDiff = totalScores[i] - meanTotal;
      numerator += itemDiff * totalDiff;
      sumSqItem += itemDiff * itemDiff;
      sumSqTotal += totalDiff * totalDiff;
    }

    const denominator = Math.sqrt(sumSqItem * sumSqTotal);
    if (denominator === 0) return 0.5;

    return numerator / denominator;
  }

  /**
   * Analyze distractor effectiveness
   */
  static analyzeDistractors(
    options: string[],
    selections: number[], // Count of times each option was selected
    correctIndex: number
  ): DistractorStats[] {
    const totalSelections = selections.reduce((a, b) => a + b, 0);
    if (totalSelections === 0) {
      return options.map((opt, idx) => ({
        optionIndex: idx,
        optionText: opt,
        selectionCount: 0,
        selectionRate: 0,
        effectiveness: 0
      }));
    }

    return options.map((opt, idx) => {
      const selectionCount = selections[idx] || 0;
      const selectionRate = (selectionCount / totalSelections) * 100;
      
      // Effectiveness: Higher for distractors that are selected by students
      // but not the correct answer. Ideal distractor: 10-30% selection rate
      let effectiveness = 0;
      if (idx !== correctIndex) {
        if (selectionRate >= 10 && selectionRate <= 30) {
          effectiveness = 1.0; // Optimal
        } else if (selectionRate > 30 && selectionRate <= 50) {
          effectiveness = 0.7; // Good
        } else if (selectionRate > 5 && selectionRate < 10) {
          effectiveness = 0.5; // Acceptable
        } else if (selectionRate > 50) {
          effectiveness = 0.3; // Too attractive (might be ambiguous)
        } else {
          effectiveness = 0.1; // Poor (too obvious it's wrong)
        }
      }

      return {
        optionIndex: idx,
        optionText: opt,
        selectionCount,
        selectionRate,
        effectiveness
      };
    });
  }

  /**
   * Get default IRT parameters for new questions
   */
  static getDefaultParameters(): IRTParameters {
    return {
      difficulty: 0.0,      // Medium difficulty
      discrimination: 1.0,  // Moderate discrimination
      guessing: 0.25        // 25% for 4-option MCQ
    };
  }

  /**
   * Constrain difficulty to valid range
   */
  private static constrainDifficulty(difficulty: number): number {
    return Math.max(-3.0, Math.min(3.0, difficulty));
  }

  /**
   * Constrain discrimination to valid range
   */
  private static constrainDiscrimination(discrimination: number): number {
    return Math.max(0.5, Math.min(2.5, Math.abs(discrimination)));
  }

  /**
   * Constrain guessing to valid range
   */
  private static constrainGuessing(guessing: number): number {
    return Math.max(0.0, Math.min(0.5, guessing));
  }

  /**
   * Estimate question difficulty from content characteristics
   */
  static estimateDifficultyFromContent(
    questionText: string,
    options: string[],
    passageLength: number,
    vocabularyComplexity: number, // 0-1 scale
    grammaticalComplexity: number  // 0-1 scale
  ): number {
    // Base difficulty from question length
    const questionWords = questionText.split(/\s+/).length;
    let difficulty = 0;

    // Question length factor
    if (questionWords > 30) difficulty += 0.5;
    if (questionWords > 50) difficulty += 0.5;

    // Passage length factor
    if (passageLength > 500) difficulty += 0.3;
    if (passageLength > 1000) difficulty += 0.3;

    // Vocabulary complexity
    difficulty += vocabularyComplexity * 1.0;

    // Grammatical complexity
    difficulty += grammaticalComplexity * 0.8;

    // Option complexity (average length)
    const avgOptionLength = options.reduce((sum, opt) => sum + opt.split(/\s+/).length, 0) / options.length;
    if (avgOptionLength > 10) difficulty += 0.3;

    return this.constrainDifficulty(difficulty);
  }

  /**
   * Determine if question needs recalibration
   */
  static needsRecalibration(performance: QuestionPerformance): boolean {
    // Recalibrate if:
    // 1. Low discrimination (< 0.3)
    // 2. Extreme difficulty (p-value < 0.1 or > 0.9)
    // 3. Poor distractor effectiveness
    // 4. Sufficient attempts (> 30) for reliable statistics

    if (performance.totalAttempts < 30) return false;

    const lowDiscrimination = performance.discriminationIndex < 0.3;
    const extremeDifficulty = performance.pValue < 0.1 || performance.pValue > 0.9;
    const poorDistractors = performance.distractorAnalysis
      .filter(d => d.optionIndex !== performance.irtParameters.difficulty)
      .some(d => d.effectiveness < 0.2);

    return lowDiscrimination || extremeDifficulty || poorDistractors;
  }
}

