/**
 * Adaptive Difficulty Service
 * Selects questions dynamically based on student performance
 */

import { IRTService, IRTParameters } from './IrtService';

export interface StudentPerformance {
  studentId: string;
  ability: number; // Estimated ability (theta) from IRT
  recentScores: number[]; // Recent test scores
  categoryPerformance: Record<string, number>; // Performance by category
  levelPerformance: Record<string, number>; // Performance by level
}

export interface QuestionSelection {
  questionId: string;
  difficulty: number;
  category: string;
  level: string;
  irtParameters: IRTParameters;
  expectedProbability: number; // Probability of correct answer for this student
}

export class AdaptiveDifficultyService {
  /**
   * Select questions adaptively based on student performance
   */
  static selectAdaptiveQuestions(
    availableQuestions: any[],
    studentPerformance: StudentPerformance,
    targetCount: number,
    targetDifficulty: 'easy' | 'medium' | 'hard' | 'expert' = 'medium'
  ): any[] {
    // Estimate student ability if not provided
    if (!studentPerformance.ability && studentPerformance.recentScores.length > 0) {
      studentPerformance.ability = this.estimateAbility(studentPerformance.recentScores);
    }

    // Filter questions by category and level if needed
    let filteredQuestions = availableQuestions;

    // Calculate expected probability for each question
    const questionsWithProbability = filteredQuestions.map(q => {
      const irtParams = q.irtParameters || IRTService.getDefaultParameters();
      const expectedProbability = IRTService.calculateProbability(
        studentPerformance.ability,
        irtParams
      );

      return {
        question: q,
        expectedProbability,
        difficulty: irtParams.difficulty,
        distance: Math.abs(expectedProbability - this.getTargetProbability(targetDifficulty))
      };
    });

    // Sort by distance from target probability (closest first)
    questionsWithProbability.sort((a, b) => a.distance - b.distance);

    // Select questions that provide optimal challenge
    // Target: 60-80% success rate for optimal learning
    const optimalRange = this.getOptimalProbabilityRange(targetDifficulty);
    const selected = questionsWithProbability
      .filter(q => 
        q.expectedProbability >= optimalRange.min && 
        q.expectedProbability <= optimalRange.max
      )
      .slice(0, targetCount);

    // If not enough in optimal range, add closest questions
    if (selected.length < targetCount) {
      const remaining = questionsWithProbability
        .filter(q => !selected.includes(q))
        .slice(0, targetCount - selected.length);
      selected.push(...remaining);
    }

    return selected.map(s => s.question);
  }

  /**
   * Estimate student ability from recent scores
   */
  private static estimateAbility(recentScores: number[]): number {
    if (recentScores.length === 0) return 0; // Default to medium ability

    // Convert percentage scores to ability (theta)
    // Average score of 50% = ability 0
    // Average score of 90% = ability +1.5
    // Average score of 10% = ability -1.5
    const avgScore = recentScores.reduce((a, b) => a + b, 0) / recentScores.length;
    const normalizedScore = (avgScore / 100) * 2 - 1; // Convert 0-100 to -1 to +1
    return normalizedScore * 1.5; // Scale to -1.5 to +1.5
  }

  /**
   * Get target probability for difficulty level
   */
  private static getTargetProbability(difficulty: 'easy' | 'medium' | 'hard' | 'expert'): number {
    const targets = {
      'easy': 0.85,    // 85% success rate
      'medium': 0.70,  // 70% success rate
      'hard': 0.50,    // 50% success rate
      'expert': 0.30   // 30% success rate
    };
    return targets[difficulty];
  }

  /**
   * Get optimal probability range for difficulty level
   */
  private static getOptimalProbabilityRange(difficulty: 'easy' | 'medium' | 'hard' | 'expert'): { min: number; max: number } {
    const ranges = {
      'easy': { min: 0.75, max: 0.95 },
      'medium': { min: 0.60, max: 0.80 },
      'hard': { min: 0.40, max: 0.60 },
      'expert': { min: 0.20, max: 0.40 }
    };
    return ranges[difficulty];
  }

  /**
   * Adjust question difficulty based on real-time performance
   */
  static adjustDifficulty(
    currentDifficulty: number,
    recentCorrect: number,
    recentTotal: number,
    targetSuccessRate: number = 0.70
  ): number {
    if (recentTotal === 0) return currentDifficulty;

    const actualSuccessRate = recentCorrect / recentTotal;
    const difference = actualSuccessRate - targetSuccessRate;

    // Adjust difficulty: if too easy (high success), increase difficulty
    // If too hard (low success), decrease difficulty
    const adjustment = difference * 0.5; // Gradual adjustment
    const newDifficulty = currentDifficulty - adjustment; // Inverse relationship

    return Math.max(-3, Math.min(3, newDifficulty));
  }

  /**
   * Select next question based on current performance
   */
  static selectNextQuestion(
    availableQuestions: any[],
    studentAbility: number,
    recentAnswers: { correct: boolean; questionDifficulty: number }[],
    targetDifficulty: 'easy' | 'medium' | 'hard' | 'expert' = 'medium'
  ): any | null {
    if (availableQuestions.length === 0) return null;

    // Calculate recent performance
    const recentCorrect = recentAnswers.filter(a => a.correct).length;
    const recentTotal = recentAnswers.length;
    const recentSuccessRate = recentTotal > 0 ? recentCorrect / recentTotal : 0.5;

    // Adjust target based on recent performance
    let adjustedTarget = targetDifficulty;
    if (recentSuccessRate > 0.85 && targetDifficulty !== 'expert') {
      // Too easy, increase difficulty
      const levels: ('easy' | 'medium' | 'hard' | 'expert')[] = ['easy', 'medium', 'hard', 'expert'];
      const currentIndex = levels.indexOf(targetDifficulty);
      if (currentIndex < levels.length - 1) {
        adjustedTarget = levels[currentIndex + 1];
      }
    } else if (recentSuccessRate < 0.40 && targetDifficulty !== 'easy') {
      // Too hard, decrease difficulty
      const levels: ('easy' | 'medium' | 'hard' | 'expert')[] = ['easy', 'medium', 'hard', 'expert'];
      const currentIndex = levels.indexOf(targetDifficulty);
      if (currentIndex > 0) {
        adjustedTarget = levels[currentIndex - 1];
      }
    }

    // Select question with appropriate difficulty
    const targetProb = this.getTargetProbability(adjustedTarget);
    const optimalRange = this.getOptimalProbabilityRange(adjustedTarget);

    const questionsWithProb = availableQuestions.map(q => {
      const irtParams = q.irtParameters || IRTService.getDefaultParameters();
      const expectedProb = IRTService.calculateProbability(studentAbility, irtParams);
      return {
        question: q,
        expectedProbability: expectedProb,
        distance: Math.abs(expectedProb - targetProb)
      };
    });

    // Sort by distance and select closest to target
    questionsWithProb.sort((a, b) => a.distance - b.distance);

    // Prefer questions in optimal range
    const inRange = questionsWithProb.find(q => 
      q.expectedProbability >= optimalRange.min && 
      q.expectedProbability <= optimalRange.max
    );

    return inRange ? inRange.question : questionsWithProb[0]?.question || null;
  }

  /**
   * Calculate optimal question sequence for adaptive testing
   */
  static calculateOptimalSequence(
    availableQuestions: any[],
    studentAbility: number,
    targetCount: number
  ): any[] {
    // Start with medium difficulty
    // Adjust based on performance as test progresses
    const sequence: any[] = [];
    const used = new Set<string>();

    // Initial selection: medium difficulty
    let currentTarget: 'easy' | 'medium' | 'hard' | 'expert' = 'medium';
    const recentAnswers: { correct: boolean; questionDifficulty: number }[] = [];

    for (let i = 0; i < targetCount && sequence.length < availableQuestions.length; i++) {
      const remaining = availableQuestions.filter(q => !used.has(q.id || String(i)));
      
      if (remaining.length === 0) break;

      // Select next question adaptively
      const nextQuestion = this.selectNextQuestion(
        remaining,
        studentAbility,
        recentAnswers,
        currentTarget
      );

      if (nextQuestion) {
        sequence.push(nextQuestion);
        used.add(nextQuestion.id || String(i));

        // Simulate expected performance (for sequence planning)
        const irtParams = nextQuestion.irtParameters || IRTService.getDefaultParameters();
        const expectedProb = IRTService.calculateProbability(studentAbility, irtParams);
        const expectedCorrect = Math.random() < expectedProb;

        recentAnswers.push({
          correct: expectedCorrect,
          questionDifficulty: irtParams.difficulty
        });

        // Update target difficulty based on simulated performance
        const recentSuccess = recentAnswers.filter(a => a.correct).length / recentAnswers.length;
        if (recentSuccess > 0.85 && currentTarget !== 'expert') {
          const levels: ('easy' | 'medium' | 'hard' | 'expert')[] = ['easy', 'medium', 'hard', 'expert'];
          const idx = levels.indexOf(currentTarget);
          if (idx < levels.length - 1) currentTarget = levels[idx + 1];
        } else if (recentSuccess < 0.40 && currentTarget !== 'easy') {
          const levels: ('easy' | 'medium' | 'hard' | 'expert')[] = ['easy', 'medium', 'hard', 'expert'];
          const idx = levels.indexOf(currentTarget);
          if (idx > 0) currentTarget = levels[idx - 1];
        }
      }
    }

    return sequence;
  }
}

