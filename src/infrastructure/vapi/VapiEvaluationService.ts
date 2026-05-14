import { prisma } from '@infrastructure/prisma/connection';
import { logger } from '@shared/utils/logger';
import axios from 'axios';

export class VapiEvaluationService {
    private static readonly MISTRAL_API_KEY = process.env.MISTRAL_API_KEY || process.env.MISTRAL_API_KEY_2;
    private static readonly MISTRAL_MODEL = process.env.MISTRAL_MODEL || 'mistral-small-latest';

    /**
     * Performs high-fidelity evaluation using Mistral AI.
     * Fixes the "Horrible Evaluation" issue and satisfies the request for Mistral integration.
     */
    public static async evaluateCall(
        callId: string,
        simulationType: 'voice' | 'immigration',
        options?: { preloadedTranscript?: string; simulationId?: string }
    ) {
        logger.info(`[VapiEvaluation] Starting Mistral evaluation for ${callId} (${simulationType})`);

        const transcripts = await prisma.vapiTranscript.findMany({
            where: { callId },
            orderBy: { createdAt: 'asc' }
        });

        // Build transcript with three-source fallback so scoring is never lost when VAPI webhook
        // didn't fire (call dropped/ejected): DB transcripts -> preloaded client transcript -> abort.
        let fullTranscript = '';
        if (transcripts && transcripts.length > 0) {
            fullTranscript = transcripts
                .map(t => `${t.language === 'assistant' || t.language === 'ai' ? 'AI' : 'User'}: ${t.transcript}`)
                .join('\n');
        } else if (options?.preloadedTranscript && options.preloadedTranscript.trim().length > 0) {
            fullTranscript = options.preloadedTranscript.trim();
            logger.info(`[VapiEvaluation] Using client-provided transcript for ${callId} (DB empty)`);
        }

        if (!fullTranscript || fullTranscript.length < 20) {
            logger.warn(`[VapiEvaluation] No usable transcript for ${callId}`);
            return null;
        }

        // VALIDITY CHECK: ensure the simulation meets the minimum thresholds before scoring.
        // If invalid, mark the simulation accordingly and skip Mistral evaluation.
        if (options?.simulationId && simulationType === 'voice') {
            const validity = await this.checkValidity(options.simulationId, fullTranscript);
            if (!validity.isValid) {
                logger.warn(`[VapiEvaluation] Simulation ${options.simulationId} INVALID: ${validity.reasons.join(', ')}`);
                await this.markInvalid(options.simulationId, validity.reasons, fullTranscript);
                return { invalid: true, reasons: validity.reasons };
            }
        }

        try {
            const evaluation = await this.performMistralScoring(fullTranscript, simulationType);
            logger.info(`[VapiEvaluation] Successfully evaluated ${callId} using Mistral`);

            // Persist scores back to the simulation record so the results page can render real data
            if (options?.simulationId) {
                await this.persistEvaluation(options.simulationId, simulationType, evaluation, fullTranscript);
            }

            return evaluation;
        } catch (error) {
            logger.error(`[VapiEvaluation] Mistral scoring failed for ${callId}`, error);
            throw error;
        }
    }

    /**
     * Validates that a voice simulation has enough data to be reliably scored.
     * Returns reasons array (empty if valid).
     */
    private static async checkValidity(simulationId: string, transcript: string): Promise<{ isValid: boolean; reasons: string[] }> {
        const reasons: string[] = [];
        try {
            const sim = await prisma.voiceSimulation.findUnique({
                where: { id: simulationId },
                select: { duration: true, resultsData: true, createdAt: true, updatedAt: true }
            });
            if (!sim) return { isValid: false, reasons: ['simulation_not_found'] };

            const totalDuration = sim.duration || 600;
            const minCallDuration = totalDuration * 0.3; // require 30% minimum (3 min on a 10-min sim)

            // Estimate call duration from updatedAt - createdAt as fallback
            const estimatedCallSeconds = sim.updatedAt && sim.createdAt
                ? Math.floor((sim.updatedAt.getTime() - sim.createdAt.getTime()) / 1000)
                : 0;

            // 1. Minimum call duration
            if (estimatedCallSeconds > 0 && estimatedCallSeconds < minCallDuration) {
                reasons.push(`call_too_short (${estimatedCallSeconds}s < ${minCallDuration}s)`);
            }

            // 2. Minimum student speech presence
            const userLines = transcript.split('\n').filter(l => /^User:/i.test(l));
            const userText = userLines.map(l => l.replace(/^User:\s*/i, '')).join(' ').trim();
            if (userLines.length < 2) {
                reasons.push('insufficient_student_responses');
            }
            if (userText.split(/\s+/).filter(Boolean).length < 30) {
                reasons.push('insufficient_speech_volume');
            }

            // 3. Cheat events check - 2+ tab switches invalidates
            const cheatEvents = (sim.resultsData as any)?.cheatEvents || [];
            const tabSwitches = cheatEvents.filter((e: any) => e.type === 'tab_switch').length;
            if (tabSwitches >= 2) {
                reasons.push(`excessive_tab_switches (${tabSwitches})`);
            }

            return { isValid: reasons.length === 0, reasons };
        } catch (e: any) {
            logger.warn(`[VapiEvaluation] Validity check failed: ${e?.message}`);
            // Fail-open: don't block grading on validity check errors
            return { isValid: true, reasons: [] };
        }
    }

    private static async markInvalid(simulationId: string, reasons: string[], transcript: string) {
        try {
            await prisma.voiceSimulation.update({
                where: { id: simulationId },
                data: {
                    status: 'COMPLETED',
                    aiEvaluationStatus: 'FAILED',
                    aiEvaluationCompletedAt: new Date(),
                    overallScore: 0,
                    feedback: `Simulation invalide. Raisons: ${reasons.join(', ')}. Veuillez réessayer en respectant les consignes.`,
                    resultsData: { invalid: true, reasons, transcript } as any
                }
            });
        } catch (e: any) {
            logger.warn(`[VapiEvaluation] Failed to mark invalid: ${e?.message}`);
        }
    }

    private static async persistEvaluation(
        simulationId: string,
        simulationType: 'voice' | 'immigration',
        evaluation: any,
        transcript: string
    ) {
        try {
            const overall = Number(evaluation?.overall ?? 0) || 0;
            if (simulationType === 'voice') {
                await prisma.voiceSimulation.update({
                    where: { id: simulationId },
                    data: {
                        status: 'COMPLETED',
                        aiEvaluationStatus: 'COMPLETED',
                        aiEvaluationCompletedAt: new Date(),
                        overallScore: overall,
                        fluencyScore: Number(evaluation?.fluency ?? 0) || 0,
                        grammarScore: Number(evaluation?.grammar ?? 0) || 0,
                        vocabularyScore: Number(evaluation?.vocabulary ?? 0) || 0,
                        pronunciationScore: Number(evaluation?.pronunciation ?? 0) || 0,
                        coherenceScore: Number(evaluation?.coherence ?? 0) || 0,
                        feedback: typeof evaluation?.feedback === 'string' ? evaluation.feedback : null,
                        resultsData: { ...evaluation, transcript } as any
                    }
                });
            } else {
                // Immigration simulation - schema may differ, persist what we can
                await prisma.voiceSimulation.updateMany({
                    where: { id: simulationId },
                    data: {
                        status: 'COMPLETED',
                        aiEvaluationStatus: 'COMPLETED',
                        aiEvaluationCompletedAt: new Date(),
                        overallScore: overall,
                        feedback: typeof evaluation?.feedback === 'string' ? evaluation.feedback : null,
                        resultsData: { ...evaluation, transcript } as any
                    }
                });
            }
        } catch (e: any) {
            logger.warn(`[VapiEvaluation] Failed to persist evaluation for ${simulationId}: ${e?.message || e}`);
        }
    }

    private static async performMistralScoring(transcript: string, type: 'voice' | 'immigration') {
        if (!this.MISTRAL_API_KEY) {
            throw new Error('MISTRAL_API_KEY is missing in environment variables');
        }

        const prompt = type === 'voice'
            ? this.getVoiceEvaluationPrompt(transcript)
            : this.getImmigrationEvaluationPrompt(transcript);

        const response = await axios.post(
            'https://api.mistral.ai/v1/chat/completions',
            {
                model: this.MISTRAL_MODEL,
                messages: [
                    { role: 'system', content: 'You are an expert TCF/TEF and Immigration examiner. Return ONLY a valid JSON object.' },
                    { role: 'user', content: prompt }
                ],
                response_format: { type: "json_object" }
            },
            {
                headers: {
                    'Authorization': `Bearer ${this.MISTRAL_API_KEY}`,
                    'Content-Type': 'application/json'
                }
            }
        );

        const result = response.data?.choices?.[0]?.message?.content;
        try {
            return JSON.parse(result);
        } catch (e) {
            logger.error('[VapiEvaluation] Failed to parse Mistral JSON', { result });
            throw new Error('Invalid JSON received from Mistral');
        }
    }

    private static getVoiceEvaluationPrompt(transcript: string) {
        return `
# ROLE
Tu es un évaluateur expert pour le test TCF/TEF (Test de Connaissance du Français).

# MANDAT
Analyse la transcription suivante et fournis un score détaillé de 0 à 100 pour chaque critère, ainsi qu'un feedback constructif.

# CRITÈRES D'ÉVALUATION (0-100)
1. fluencyScore : Rythme de parole, hésitations (euh, pauses), débit naturel.
2. grammarScore : Conjugaison (temps verbaux), syntaxe, accords.
3. vocabularyScore : Richesse lexicale, précision des termes, répétitions.
4. pronunciationScore : Clarté des sons, accentuation, compréhensibilité.
5. coherenceScore : Logique des réponses, capacité à argumenter.

# TRANSCRIPTION DES ÉCHANGES
${transcript}

# FORMAT DE SORTIE (JSON STRICT)
{
  "fluency": number,
  "grammar": number,
  "vocabulary": number,
  "pronunciation": number,
  "coherence": number,
  "overall": number,
  "detectedTenses": string[],
  "tenseErrors": string[],
  "strengths": string[],
  "weaknesses": string[],
  "feedback": "Texte détaillé en français",
  "recommendedLevel": "A1|A2|B1|B2|C1|C2"
}
`;
    }

    private static getImmigrationEvaluationPrompt(transcript: string) {
        return `
# ROLE
Tu es un agent d'immigration expert évaluant la crédibilité et le projet d'un candidat.

# MANDAT
Évalue l'entretien d'immigration selon les critères suivants (0-100).

# CRITÈRES
1. relevanceScore : La réponse répond-elle directement à la question ?
2. completenessScore : Les détails fournis sont-ils suffisants ?
3. clarityScore : La communication est-elle claire ?
4. languageScore : Niveau de maîtrise du français.
5. credibilityScore : Cohérence du projet et confiance.

# TRANSCRIPTION
${transcript}

# FORMAT DE SORTIE (JSON STRICT)
{
  "relevance": number,
  "completeness": number,
  "clarity": number,
  "language": number,
  "credibility": number,
  "overall": number,
  "strengths": string[],
  "weaknesses": string[],
  "feedback": "Analyse détaillée de la crédibilité du projet"
}
`;
    }
}
