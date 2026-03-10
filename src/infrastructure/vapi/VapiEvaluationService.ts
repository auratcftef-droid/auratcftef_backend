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
    public static async evaluateCall(callId: string, simulationType: 'voice' | 'immigration') {
        logger.info(`[VapiEvaluation] Starting Mistral evaluation for ${callId} (${simulationType})`);

        const call = await prisma.vapiCall.findFirst({
            where: { callId }
        });

        const transcripts = await prisma.vapiTranscript.findMany({
            where: { callId },
            orderBy: { createdAt: 'asc' }
        });

        if (!call || (!call.transcriptUrl && (!transcripts || transcripts.length === 0))) {
            logger.warn(`[VapiEvaluation] No transcript found for ${callId}`);
            return;
        }

        const fullTranscript = transcripts
            .map(t => `${t.language === 'assistant' || t.language === 'ai' ? 'AI' : 'User'}: ${t.transcript}`)
            .join('\n');

        try {
            const evaluation = await this.performMistralScoring(fullTranscript, simulationType);

            logger.info(`[VapiEvaluation] Successfully evaluated ${callId} using Mistral`);
            return evaluation;
        } catch (error) {
            logger.error(`[VapiEvaluation] Mistral scoring failed for ${callId}`, error);
            throw error;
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
