/**
 * Statistical Analysis Service
 * Provides comprehensive statistical analysis for question quality assessment
 */

import { IRTService, QuestionPerformance, DistractorStats } from './IrtService';

export interface QuestionStatistics {
  questionId: string;
  pValue: number;                    // Proportion correct
  discriminationIndex: number;        // Point-biserial correlation
  difficultyLevel: 'easy' | 'medium' | 'hard' | 'expert';
  irtDifficulty: number;             // IRT difficulty parameter
  irtDiscrimination: number;         // IRT discrimination parameter
  distractorAnalysis: DistractorStats[];
  reliability: number;               // Cronbach's alpha contribution
  itemFit: number;                   // Item fit statistic (0-1, higher = better)
  needsReview: boolean;
  reviewReason: string[];
}

export interface TestStatistics {
  testId: string;
  totalQuestions: number;
  averageDifficulty: number;
  averageDiscrimination: number;
  reliability: number;                // Cronbach's alpha
  meanScore: number;
  standardDeviation: number;
  questionStats: QuestionStatistics[];
}

export class StatisticalAnalysisService {
  /**
   * Calculate comprehensive statistics for a question
   */
  static calculateQuestionStatistics(
    questionId: string,
    correctCount: number,
    totalAttempts: number,
    abilityScores: number[],
    correctAnswers: boolean[],
    totalScores: number[],
    optionSelections: number[],
    correctIndex: number,
    options: string[]
  ): QuestionStatistics {
    // P-value
    const pValue = totalAttempts > 0 ? correctCount / totalAttempts : 0.5;

    // Discrimination index
    const discriminationIndex = IRTService.calculateDiscriminationIndex(
      correctAnswers,
      totalScores
    );

    // IRT parameters
    const irtParams = IRTService.calculateIRTParameters(
      correctCount,
      totalAttempts,
      abilityScores,
      correctAnswers
    );

    // Distractor analysis
    const distractorAnalysis = IRTService.analyzeDistractors(
      options,
      optionSelections,
      correctIndex
    );

    // Difficulty level classification
    const difficultyLevel = this.classifyDifficulty(pValue, irtParams.difficulty);

    // Item fit (how well the question fits the IRT model)
    const itemFit = this.calculateItemFit(abilityScores, correctAnswers, irtParams);

    // Reliability contribution (simplified)
    const reliability = this.calculateReliabilityContribution(discriminationIndex);

    // Determine if review is needed
    const { needsReview, reasons } = this.assessQuestionQuality({
      pValue,
      discriminationIndex,
      irtParams,
      distractorAnalysis,
      itemFit,
      totalAttempts
    });

    return {
      questionId,
      pValue,
      discriminationIndex,
      difficultyLevel,
      irtDifficulty: irtParams.difficulty,
      irtDiscrimination: irtParams.discrimination,
      distractorAnalysis,
      reliability,
      itemFit,
      needsReview,
      reviewReason: reasons
    };
  }

  /**
   * Classify difficulty level
   */
  private static classifyDifficulty(
    pValue: number,
    irtDifficulty: number
  ): 'easy' | 'medium' | 'hard' | 'expert' {
    // Combine p-value and IRT difficulty
    const combinedDifficulty = (pValue * 2 - 1) * 3 + irtDifficulty;
    
    if (combinedDifficulty < -1.5) return 'easy';
    if (combinedDifficulty < 0.5) return 'medium';
    if (combinedDifficulty < 2.0) return 'hard';
    return 'expert';
  }

  /**
   * Calculate item fit statistic
   */
  private static calculateItemFit(
    abilityScores: number[],
    correctAnswers: boolean[],
    irtParams: any
  ): number {
    if (abilityScores.length === 0) return 0.5;

    // Calculate expected vs observed correctness
    let sumSquaredError = 0;
    let total = 0;

    for (let i = 0; i < abilityScores.length; i++) {
      const expected = IRTService.calculateProbability(abilityScores[i], irtParams);
      const observed = correctAnswers[i] ? 1 : 0;
      const error = expected - observed;
      sumSquaredError += error * error;
      total++;
    }

    // Fit statistic: 1 - (mean squared error)
    const mse = sumSquaredError / total;
    return Math.max(0, Math.min(1, 1 - mse));
  }

  /**
   * Calculate reliability contribution
   */
  private static calculateReliabilityContribution(discriminationIndex: number): number {
    // Higher discrimination = higher reliability contribution
    return Math.max(0, Math.min(1, discriminationIndex));
  }

  /**
   * Assess question quality and determine if review is needed
   */
  private static assessQuestionQuality(params: {
    pValue: number;
    discriminationIndex: number;
    irtParams: any;
    distractorAnalysis: DistractorStats[];
    itemFit: number;
    totalAttempts: number;
  }): { needsReview: boolean; reasons: string[] } {
    const { pValue, discriminationIndex, irtParams, distractorAnalysis, itemFit, totalAttempts } = params;
    const reasons: string[] = [];

    // Need sufficient attempts for reliable statistics
    if (totalAttempts < 30) {
      return { needsReview: false, reasons: ['Insufficient attempts for analysis'] };
    }

    // Check discrimination
    if (discriminationIndex < 0.2) {
      reasons.push('Low discrimination index (< 0.2)');
    }

    // Check difficulty
    if (pValue < 0.1) {
      reasons.push('Extremely difficult (p-value < 0.1)');
    } else if (pValue > 0.9) {
      reasons.push('Extremely easy (p-value > 0.9)');
    }

    // Check IRT parameters
    if (Math.abs(irtParams.difficulty) > 2.5) {
      reasons.push('Extreme IRT difficulty parameter');
    }

    if (irtParams.discrimination < 0.5) {
      reasons.push('Low IRT discrimination parameter');
    }

    // Check distractor effectiveness
    const poorDistractors = distractorAnalysis
      .filter(d => d.effectiveness < 0.2 && d.selectionRate > 0)
      .length;

    if (poorDistractors > 1) {
      reasons.push(`${poorDistractors} ineffective distractors`);
    }

    // Check item fit
    if (itemFit < 0.6) {
      reasons.push('Poor item fit to IRT model');
    }

    return {
      needsReview: reasons.length > 0,
      reasons
    };
  }

  /**
   * Calculate test-level statistics
   */
  static calculateTestStatistics(
    testId: string,
    questionStats: QuestionStatistics[],
    studentScores: number[]
  ): TestStatistics {
    const totalQuestions = questionStats.length;

    // Average difficulty
    const averageDifficulty = questionStats.reduce((sum, q) => sum + q.irtDifficulty, 0) / totalQuestions;

    // Average discrimination
    const averageDiscrimination = questionStats.reduce((sum, q) => sum + q.irtDiscrimination, 0) / totalQuestions;

    // Reliability (Cronbach's alpha approximation)
    const reliability = this.calculateCronbachsAlpha(questionStats);

    // Mean score and standard deviation
    const meanScore = studentScores.length > 0
      ? studentScores.reduce((a, b) => a + b, 0) / studentScores.length
      : 0;

    const variance = studentScores.length > 0
      ? studentScores.reduce((sum, score) => sum + Math.pow(score - meanScore, 2), 0) / studentScores.length
      : 0;

    const standardDeviation = Math.sqrt(variance);

    return {
      testId,
      totalQuestions,
      averageDifficulty,
      averageDiscrimination,
      reliability,
      meanScore,
      standardDeviation,
      questionStats
    };
  }

  /**
   * Calculate Cronbach's alpha (reliability coefficient)
   */
  private static calculateCronbachsAlpha(questionStats: QuestionStatistics[]): number {
    if (questionStats.length < 2) return 0.5;

    // Simplified Cronbach's alpha calculation
    // Based on average item discrimination
    const avgDiscrimination = questionStats.reduce((sum, q) => sum + q.discriminationIndex, 0) / questionStats.length;
    const k = questionStats.length;
    
    // Approximation: alpha ≈ (k * avg_r) / (1 + (k-1) * avg_r)
    // where avg_r is average inter-item correlation (approximated by discrimination)
    const avgR = avgDiscrimination * 0.7; // Scale down for inter-item correlation
    const alpha = (k * avgR) / (1 + (k - 1) * avgR);

    return Math.max(0, Math.min(1, alpha));
  }

  /**
   * Generate quality report for a question
   */
  static generateQualityReport(stats: QuestionStatistics): string {
    const report: string[] = [];

    report.push(`Question ID: ${stats.questionId}`);
    report.push(`Difficulty: ${stats.difficultyLevel} (IRT: ${stats.irtDifficulty.toFixed(2)})`);
    report.push(`P-value: ${(stats.pValue * 100).toFixed(1)}%`);
    report.push(`Discrimination: ${stats.discriminationIndex.toFixed(3)}`);
    report.push(`Item Fit: ${(stats.itemFit * 100).toFixed(1)}%`);

    if (stats.needsReview) {
      report.push(`\n⚠️ Review Needed:`);
      stats.reviewReason.forEach(reason => {
        report.push(`  - ${reason}`);
      });
    }

    report.push(`\nDistractor Analysis:`);
    stats.distractorAnalysis.forEach((dist, idx) => {
      if (idx !== stats.irtDifficulty) { // Not the correct answer
        report.push(`  Option ${String.fromCharCode(65 + idx)}: ${dist.selectionRate.toFixed(1)}% selected (Effectiveness: ${(dist.effectiveness * 100).toFixed(0)}%)`);
      }
    });

    return report.join('\n');
  }
}

