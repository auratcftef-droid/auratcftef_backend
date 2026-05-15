import { prisma } from '@infrastructure/prisma/connection';
import { logger } from '@shared/utils/logger';

/**
 * TCF Canada 2026 Official Scoring System
 * 
 * TCF Canada Structure:
 * - Compréhension orale: 25 questions × 1 point = 25 points → scaled to CEFR level
 * - Compréhension écrite: 25 questions × 1 point = 25 points → scaled to CEFR level  
 * - Expression écrite: 3 tasks × 150 points = 450 points (graded 0-450)
 * - Expression orale: 3 tasks × 150 points = 450 points (graded 0-450)
 * 
 * Total: 1000 points maximum
 * 
 * CEFR Level Thresholds (based on total score):
 * A1: 100-199 points
 * A2: 200-299 points  
 * B1: 300-399 points
 * B2: 400-499 points
 * C1: 500-599 points
 * C2: 600+ points
 */

export interface TcfTefScoreResult {
  rawScore: number;
  maxRawScore: number;
  scaledScore: number; // 0-1000 scale
  percentage: number; // 0-100%
  cefrLevel: 'A1' | 'A2' | 'B1' | 'B2' | 'C1' | 'C2' | 'Pre-A1';
  sectionScores: {
    comprehensionOrale: { score: number; max: number; percentage: number };
    comprehensionEcrite: { score: number; max: number; percentage: number };
    expressionEcrite: { score: number; max: number; percentage: number; details?: TaskScore[] };
    expressionOrale: { score: number; max: number; percentage: number; details?: TaskScore[] };
  };
  feedback: {
    strengths: string[];
    weaknesses: string[];
    recommendations: string[];
  };
}

export interface TaskScore {
  taskNumber: number;
  score: number;
  maxScore: number;
  criteria: {
    coherence: number; // 22%
    richesse: number; // 20%
    syntaxe: number; // 18%
    orthographe: number; // 12%
    pertinence: number; // 8%
    realisation: number; // 20%
  };
  feedback: string;
}

export interface ExpressionCriteria {
  coherence: number; // 0-2.2 points (22%)
  richesse: number; // 0-2.0 points (20%)
  syntaxe: number; // 0-1.8 points (18%)
  orthographe: number; // 0-1.2 points (12%)
  pertinence: number; // 0-0.8 points (8%)
  realisation: number; // 0-2.0 points (20%)
}

export class TcfTefScoringService {
  
  /**
   * Calculate TCF Canada 2026 compliant score for a test attempt
   */
  static async calculateTcfScore(
    attemptId: string,
    userId: string
  ): Promise<TcfTefScoreResult> {
    try {
      const attempt = await prisma.testAttempt.findUnique({
        where: { id: attemptId },
        include: {
          test: {
            include: {
              questions: true
            }
          }
        }
      });

      // Fetch answers separately
      const answers = await prisma.testQuestionAnswer.findMany({
        where: { attemptId }
      });

      if (!attempt) {
        throw new Error('Test attempt not found');
      }

      const testType = attempt.test.category?.toLowerCase() || 'practice';
      
      // Determine test sections based on test type
      if (testType.includes('expression') || testType.includes('écrite') || testType.includes('orale')) {
        return this.calculateExpressionScore(attempt, answers);
      } else if (testType.includes('comprehension') || testType.includes('compréhension')) {
        return this.calculateComprehensionScore(attempt, answers);
      } else {
        // Mixed test - calculate all sections
        return this.calculateFullTcfScore(attempt, answers);
      }
    } catch (error) {
      logger.error('Error calculating TCF score:', error);
      throw error;
    }
  }

  /**
   * Calculate score for comprehension sections (Compréhension orale/écrite)
   * Binary scoring: 1 point per correct answer
   */
  private static calculateComprehensionScore(attempt: any, userAnswers: any[]): TcfTefScoreResult {
    const questions = attempt.test.questions || [];
    
    let correctCount = 0;
    const totalQuestions = questions.length;

    for (const question of questions) {
      const userAnswer = userAnswers.find((a: any) => a.questionId === question.id);
      if (userAnswer && this.isAnswerCorrect(question, userAnswer)) {
        correctCount++;
      }
    }

    // TCF Comprehension: 25 points max, scaled to 250 points on 1000 scale
    const rawScore = correctCount;
    const maxRawScore = totalQuestions;
    const percentage = maxRawScore > 0 ? (rawScore / maxRawScore) * 100 : 0;
    
    // Scale to TCF 1000-point system (comprehension sections = 250 points each)
    const scaledScore = Math.round((percentage / 100) * 250);
    const cefrLevel = this.getCefrLevelFromScore(scaledScore, 250);

    return {
      rawScore,
      maxRawScore,
      scaledScore,
      percentage,
      cefrLevel,
      sectionScores: {
        comprehensionOrale: { score: rawScore, max: maxRawScore, percentage },
        comprehensionEcrite: { score: 0, max: 0, percentage: 0 },
        expressionEcrite: { score: 0, max: 0, percentage: 0 },
        expressionOrale: { score: 0, max: 0, percentage: 0 }
      },
      feedback: this.generateComprehensionFeedback(percentage, cefrLevel)
    };
  }

  /**
   * Calculate score for expression sections (Expression écrite/orale)
   * Uses TCF 2026 6-criteria grid
   */
  private static calculateExpressionScore(attempt: any, userAnswers: any[]): TcfTefScoreResult {
    const questions = attempt.test.questions || [];
    
    const taskScores: TaskScore[] = [];
    let totalExpressionScore = 0;
    const maxExpressionScore = questions.length * 150; // 150 points per task

    for (let i = 0; i < questions.length; i++) {
      const question = questions[i];
      const userAnswer = userAnswers.find((a: any) => a.questionId === question.id);
      
      // For expression tasks, we need AI evaluation or manual grading
      // For now, calculate based on word count and basic criteria
      const taskScore = this.evaluateExpressionTask(
        question,
        userAnswer?.answer || '',
        i + 1
      );
      
      taskScores.push(taskScore);
      totalExpressionScore += taskScore.score;
    }

    const percentage = maxExpressionScore > 0 
      ? (totalExpressionScore / maxExpressionScore) * 100 
      : 0;
    
    // Scale to TCF 1000-point system (expression sections = 450 points each)
    const scaledScore = Math.round((percentage / 100) * 450);
    const cefrLevel = this.getCefrLevelFromScore(scaledScore, 450);

    const isEcrite = attempt.test.category?.toLowerCase().includes('écrite');

    return {
      rawScore: totalExpressionScore,
      maxRawScore: maxExpressionScore,
      scaledScore,
      percentage,
      cefrLevel,
      sectionScores: {
        comprehensionOrale: { score: 0, max: 0, percentage: 0 },
        comprehensionEcrite: { score: 0, max: 0, percentage: 0 },
        expressionEcrite: isEcrite 
          ? { score: totalExpressionScore, max: maxExpressionScore, percentage, details: taskScores }
          : { score: 0, max: 0, percentage: 0 },
        expressionOrale: !isEcrite
          ? { score: totalExpressionScore, max: maxExpressionScore, percentage, details: taskScores }
          : { score: 0, max: 0, percentage: 0 }
      },
      feedback: this.generateExpressionFeedback(taskScores, cefrLevel)
    };
  }

  /**
   * Calculate full TCF score (all 4 sections)
   */
  private static calculateFullTcfScore(attempt: any, userAnswers: any[]): TcfTefScoreResult {
    const questions = attempt.test.questions || [];

    // Separate questions by type
    const comprehensionOral = questions.filter((q: any) => 
      q.type?.toLowerCase().includes('oral') || q.category?.toLowerCase().includes('oral')
    );
    const comprehensionEcrit = questions.filter((q: any) => 
      q.type?.toLowerCase().includes('ecrit') || q.category?.toLowerCase().includes('écrit')
    );
    const expressionEcrit = questions.filter((q: any) => 
      q.type?.toLowerCase().includes('essay') || q.type?.toLowerCase().includes('writing') ||
      q.type?.toLowerCase().includes('expression') && q.category?.toLowerCase().includes('écrit')
    );
    const expressionOral = questions.filter((q: any) => 
      q.type?.toLowerCase().includes('oral') && q.category?.toLowerCase().includes('expression')
    );

    // Calculate each section
    const coScore = this.calculateSectionScore(comprehensionOral, userAnswers, 25);
    const ceScore = this.calculateSectionScore(comprehensionEcrit, userAnswers, 25);
    
    // Expression sections need special handling
    const eeTasks = expressionEcrit.map((q: any, i: number) => {
      const answer = userAnswers.find((a: any) => a.questionId === q.id);
      return this.evaluateExpressionTask(q, answer?.answer || '', i + 1);
    });
    const eeScore = eeTasks.reduce((sum: number, t: TaskScore) => sum + t.score, 0);
    const eeMax = expressionEcrit.length * 150;

    const eoTasks = expressionOral.map((q: any, i: number) => {
      const answer = userAnswers.find((a: any) => a.questionId === q.id);
      return this.evaluateExpressionTask(q, answer?.answer || '', i + 1);
    });
    const eoScore = eoTasks.reduce((sum: number, t: TaskScore) => sum + t.score, 0);
    const eoMax = expressionOral.length * 150;

    // TCF 1000-point scale:
    // CO: 0-250, CE: 0-250, EE: 0-250, EO: 0-250
    const scaledCO = Math.round((coScore.percentage / 100) * 250);
    const scaledCE = Math.round((ceScore.percentage / 100) * 250);
    const scaledEE = eeMax > 0 ? Math.round((eeScore / eeMax) * 250) : 0;
    const scaledEO = eoMax > 0 ? Math.round((eoScore / eoMax) * 250) : 0;

    const totalScaledScore = scaledCO + scaledCE + scaledEE + scaledEO;
    const cefrLevel = this.getCefrLevelFromScore(totalScaledScore, 1000);

    return {
      rawScore: coScore.correct + ceScore.correct + eeScore + eoScore,
      maxRawScore: coScore.total + ceScore.total + eeMax + eoMax,
      scaledScore: totalScaledScore,
      percentage: (totalScaledScore / 1000) * 100,
      cefrLevel,
      sectionScores: {
        comprehensionOrale: { score: coScore.correct, max: coScore.total, percentage: coScore.percentage },
        comprehensionEcrite: { score: ceScore.correct, max: ceScore.total, percentage: ceScore.percentage },
        expressionEcrite: { score: eeScore, max: eeMax, percentage: eeMax > 0 ? (eeScore / eeMax) * 100 : 0, details: eeTasks },
        expressionOrale: { score: eoScore, max: eoMax, percentage: eoMax > 0 ? (eoScore / eoMax) * 100 : 0, details: eoTasks }
      },
      feedback: this.generateFullTcfFeedback(cefrLevel, totalScaledScore)
    };
  }

  /**
   * Evaluate expression task using TCF 2026 6-criteria grid
   */
  private static evaluateExpressionTask(
    question: any,
    userAnswer: string,
    taskNumber: number
  ): TaskScore {
    const wordCount = userAnswer.trim().split(/\s+/).length;
    const charCount = userAnswer.length;
    
    // Default criteria scores (would be AI-evaluated in production)
    // For now, use heuristic based on length and basic quality indicators
    const hasStructure = userAnswer.includes('.') && userAnswer.includes(',');
    const hasConnectors = /(d'abord|ensuite|puis|enfin|car|parce que|donc|cependant|mais|et|ou)/i.test(userAnswer);
    const hasNuance = /(certes|toutefois|néanmoins|par ailleurs|en revanche|cependant)/i.test(userAnswer);
    
    // TCF 2026 Criteria (out of 10 points total):
    const coherence = hasStructure && hasConnectors ? Math.min(2.2, 1.5 + (hasNuance ? 0.5 : 0)) : 0.8;
    const richesse = wordCount > 100 ? 1.6 : wordCount > 50 ? 1.2 : 0.6;
    const syntaxe = hasStructure ? 1.5 : 0.6;
    const orthographe = 0.9; // Default moderate score
    const pertinence = hasNuance ? 0.7 : 0.4;
    const realisation = wordCount > 80 ? 1.8 : wordCount > 40 ? 1.4 : 0.8;

    const totalScore = Math.round(
      (coherence + richesse + syntaxe + orthographe + pertinence + realisation) * 15
    ); // Scale to 150 points max

    return {
      taskNumber,
      score: Math.min(150, Math.max(0, totalScore)),
      maxScore: 150,
      criteria: {
        coherence: Math.round(coherence * 10) / 10,
        richesse: Math.round(richesse * 10) / 10,
        syntaxe: Math.round(syntaxe * 10) / 10,
        orthographe: Math.round(orthographe * 10) / 10,
        pertinence: Math.round(pertinence * 10) / 10,
        realisation: Math.round(realisation * 10) / 10
      },
      feedback: this.generateTaskFeedback(coherence, richesse, syntaxe, pertinence, wordCount)
    };
  }

  /**
   * Calculate section score for binary-corrected questions
   */
  private static calculateSectionScore(
    questions: any[],
    userAnswers: any[],
    maxPoints: number
  ): { correct: number; total: number; percentage: number } {
    let correct = 0;
    const total = questions.length;

    for (const question of questions) {
      const userAnswer = userAnswers.find((a: any) => a.questionId === question.id);
      if (userAnswer && this.isAnswerCorrect(question, userAnswer)) {
        correct++;
      }
    }

    return {
      correct,
      total,
      percentage: total > 0 ? (correct / total) * 100 : 0
    };
  }

  /**
   * Check if user answer is correct
   */
  private static isAnswerCorrect(question: any, userAnswer: any): boolean {
    const correctAnswer = question.correctAnswer;
    const answer = userAnswer.answer;
    const type = question.type?.toLowerCase() || '';

    if (type.includes('multiple') || type.includes('choice') || type.includes('qcm')) {
      // Multiple choice: compare indices or values
      const correctNum = parseInt(correctAnswer);
      const userNum = parseInt(answer);
      return correctNum === userNum || String(correctAnswer) === String(answer);
    } else if (type.includes('true') || type.includes('false') || type.includes('vrai') || type.includes('faux')) {
      // True/False
      const correctBool = String(correctAnswer).toLowerCase() === 'true' || 
                         String(correctAnswer).toLowerCase() === 'vrai';
      const userBool = String(answer).toLowerCase() === 'true' || 
                      String(answer).toLowerCase() === 'vrai';
      return correctBool === userBool;
    } else {
      // Fill in blank or short answer: case-insensitive match
      return String(correctAnswer).toLowerCase().trim() === String(answer).toLowerCase().trim();
    }
  }

  /**
   * Get CEFR level from scaled score
   */
  private static getCefrLevelFromScore(score: number, maxScore: number): TcfTefScoreResult['cefrLevel'] {
    const percentage = (score / maxScore) * 100;
    
    if (percentage >= 60) return 'C2';
    if (percentage >= 50) return 'C1';
    if (percentage >= 40) return 'B2';
    if (percentage >= 30) return 'B1';
    if (percentage >= 20) return 'A2';
    if (percentage >= 10) return 'A1';
    return 'Pre-A1';
  }

  /**
   * Generate feedback for comprehension sections
   */
  private static generateComprehensionFeedback(
    percentage: number,
    cefrLevel: string
  ): { strengths: string[]; weaknesses: string[]; recommendations: string[] } {
    const strengths: string[] = [];
    const weaknesses: string[] = [];
    const recommendations: string[] = [];

    if (percentage >= 80) {
      strengths.push('Excellent niveau de compréhension');
      strengths.push('Capacité à saisir les détails et les nuances');
    } else if (percentage >= 60) {
      strengths.push('Bonne compréhension globale');
      weaknesses.push('Quelques difficultés avec les détails précis');
      recommendations.push('Pratiquez avec des textes plus complexes');
    } else if (percentage >= 40) {
      strengths.push('Compréhension de base acquise');
      weaknesses.push('Difficulté avec le vocabulaire spécifique');
      weaknesses.push('Besoin de plus d\'attention aux détails');
      recommendations.push('Enrichissez votre vocabulaire thématique');
      recommendations.push('Faites des exercices de compréhension réguliers');
    } else {
      weaknesses.push('Compréhension limitée du texte');
      weaknesses.push('Difficultés majeures avec le vocabulaire');
      recommendations.push('Commencez par des textes plus simples');
      recommendations.push('Utilisez un dictionnaire régulièrement');
      recommendations.push('Pratiquez la lecture quotidienne');
    }

    return { strengths, weaknesses, recommendations };
  }

  /**
   * Generate feedback for expression tasks
   */
  private static generateExpressionFeedback(
    taskScores: TaskScore[],
    cefrLevel: string
  ): { strengths: string[]; weaknesses: string[]; recommendations: string[] } {
    const strengths: string[] = [];
    const weaknesses: string[] = [];
    const recommendations: string[] = [];

    // Average criteria across all tasks
    const avgCoherence = taskScores.reduce((sum, t) => sum + t.criteria.coherence, 0) / taskScores.length || 0;
    const avgRichesse = taskScores.reduce((sum, t) => sum + t.criteria.richesse, 0) / taskScores.length || 0;
    const avgSyntaxe = taskScores.reduce((sum, t) => sum + t.criteria.syntaxe, 0) / taskScores.length || 0;
    const avgOrthographe = taskScores.reduce((sum, t) => sum + t.criteria.orthographe, 0) / taskScores.length || 0;
    const avgPertinence = taskScores.reduce((sum, t) => sum + t.criteria.pertinence, 0) / taskScores.length || 0;
    const avgRealisation = taskScores.reduce((sum, t) => sum + t.criteria.realisation, 0) / taskScores.length || 0;

    if (avgCoherence >= 1.8) strengths.push('Structure logique et connecteurs bien utilisés');
    else if (avgCoherence < 1.2) {
      weaknesses.push('Structure et cohérence à améliorer');
      recommendations.push('Utilisez des connecteurs logiques variés (d\'abord, ensuite, cependant, etc.)');
    }

    if (avgRichesse >= 1.6) strengths.push('Vocabulaire riche et varié');
    else if (avgRichesse < 1.2) {
      weaknesses.push('Vocabulaire limité et répétitif');
      recommendations.push('Évitez les répétitions, utilisez des synonymes');
    }

    if (avgPertinence >= 0.6) strengths.push('Arguments nuancés et équilibrés');
    else {
      weaknesses.push('Manque de nuance dans les arguments');
      recommendations.push('Présentez les deux côtés d\'un argument avec "Certes... mais..."');
    }

    if (avgOrthographe >= 1.0) strengths.push('Orthographe correcte');
    else {
      weaknesses.push('Fautes d\'orthographe à corriger');
      recommendations.push('Relisez attentivement avant de soumettre');
    }

    return { strengths, weaknesses, recommendations };
  }

  /**
   * Generate task-level feedback
   */
  private static generateTaskFeedback(
    coherence: number,
    richesse: number,
    syntaxe: number,
    pertinence: number,
    wordCount: number
  ): string {
    const feedbacks: string[] = [];

    if (coherence >= 1.8) feedbacks.push('Structure logique excellente');
    else if (coherence >= 1.2) feedbacks.push('Structure acceptable, ajoutez plus de connecteurs');
    else feedbacks.push('Structure confuse, utilisez des marqueurs de lien');

    if (richesse >= 1.6) feedbacks.push('Vocabulaire riche');
    else if (richesse >= 1.0) feedbacks.push('Vocabulaire correct, évitez les répétitions');
    else feedbacks.push('Enrichissez votre vocabulaire');

    if (pertinence >= 0.6) feedbacks.push('Arguments nuancés');
    else feedbacks.push('Manque de nuance dans les arguments');

    if (wordCount < 50) feedbacks.push('Texte trop court pour le niveau demandé');
    else if (wordCount > 150) feedbacks.push('Longueur appropriée');

    return feedbacks.join('. ');
  }

  /**
   * Generate overall TCF feedback
   */
  private static generateFullTcfFeedback(
    cefrLevel: string,
    totalScore: number
  ): { strengths: string[]; weaknesses: string[]; recommendations: string[] } {
    const feedback = {
      strengths: [`Niveau CEFR: ${cefrLevel}`],
      weaknesses: [] as string[],
      recommendations: [] as string[]
    };

    switch (cefrLevel) {
      case 'C2':
        feedback.strengths.push('Maîtrise exceptionnelle de la langue');
        feedback.strengths.push('Expression fluide et nuancée');
        feedback.recommendations.push('Maintenez votre niveau avec la pratique régulière');
        break;
      case 'C1':
        feedback.strengths.push('Bonne maîtrise de la langue');
        feedback.weaknesses.push('Quelques imprécisions occasionnelles');
        feedback.recommendations.push('Perfectionnez les registres de langue');
        break;
      case 'B2':
        feedback.strengths.push('Communication efficace');
        feedback.weaknesses.push('Hésitations dans les structures complexes');
        feedback.recommendations.push('Pratiquez les structures syntaxiques avancées');
        break;
      case 'B1':
        feedback.strengths.push('Communication de base assurée');
        feedback.weaknesses.push('Vocabulaire limité dans certains domaines');
        feedback.recommendations.push('Enrichissez votre vocabulaire thématique');
        break;
      case 'A2':
        feedback.strengths.push('Compréhension des situations familières');
        feedback.weaknesses.push('Difficultés avec la langue complexe');
        feedback.recommendations.push('Concentrez-vous sur le vocabulaire quotidien');
        break;
      case 'A1':
        feedback.weaknesses.push('Connaissances très basiques');
        feedback.recommendations.push('Reprenez les fondamentaux grammaire et vocabulaire');
        break;
    }

    return feedback;
  }

  /**
   * Convert TCF score to TEF equivalent (approximate)
   */
  static convertToTef(score: TcfTefScoreResult): { 
    tefScore: number; 
    level: string;
    sections: {
      comprehension: number;
      expression: number;
    }
  } {
    // TEF uses 0-900 scale with different weighting
    const tefScore = Math.round((score.scaledScore / 1000) * 900);
    
    return {
      tefScore,
      level: score.cefrLevel,
      sections: {
        comprehension: Math.round(((score.sectionScores.comprehensionOrale.percentage + 
                                   score.sectionScores.comprehensionEcrite.percentage) / 2 / 100) * 450),
        expression: Math.round(((score.sectionScores.expressionOrale.percentage + 
                                score.sectionScores.expressionEcrite.percentage) / 2 / 100) * 450)
      }
    };
  }
}
