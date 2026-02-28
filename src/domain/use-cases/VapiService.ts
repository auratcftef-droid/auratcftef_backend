import axios from 'axios';
import fs from 'fs';
import path from 'path';
import { prisma } from '@infrastructure/prisma/connection';
import { v4 as uuidv4 } from 'uuid';
import I18nService, { Language } from './I18nService';
import { logger } from '@shared/utils/logger';

interface VapiConfig {
  apiKey: string;
  baseUrl: string;
}

interface VoiceSettings {
  provider: 'azure' | '11labs' | 'openai' | 'vapi';
  voiceId: string;
  speed?: number;
  pitch?: number;
  stability?: number;
  similarityBoost?: number;
}

interface VoiceOption {
  id: string;
  name: string;
  gender: 'MALE' | 'FEMALE';
  accent: 'FRANCE' | 'QUEBEC' | 'BELGIUM';
  description: string;
  voiceId: string;
  assistantId: string; // Pre-created VAPI Assistant ID
  quality?: 'HIGH' | 'MEDIUM' | 'LOW';
}

interface VapiTool {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: {
      type: 'object';
      properties: Record<string, any>;
      required?: string[];
    };
  };
}

interface VapiAssistant {
  id?: string;
  name: string;
  model: {
    provider: 'openai' | 'mistral' | 'google';
    model: string;
    messages: Array<{
      role: 'system' | 'user' | 'assistant';
      content: string;
    }>;
    temperature?: number;
    maxTokens?: number;
    tools?: VapiTool[];
    // Azure OpenAI specific fields (if VAPI supports them)
    azureEndpoint?: string;
    azureApiKey?: string;
    azureApiVersion?: string;
  };
  voice: VoiceSettings;
  transcriber?: {
    model: string;
    language: string;
    provider: string;
    smartFormat?: boolean;
    endpointing?: number;
    punctuate?: boolean;
    diarize?: boolean;
  };
  firstMessage?: string;
  firstMessageMode?: 'assistant-speaks-first' | 'assistant-speaks-first-with-model-generated-message' | 'assistant-waits-for-user';
  endCallMessage?: string;
  recordingEnabled?: boolean;
  hipaaEnabled?: boolean;
  clientMessages?: string[];
  serverMessages?: string[];
  silenceTimeoutSeconds?: number;
  maxDurationSeconds?: number;
  backgroundSound?: 'office' | 'none' | 'off';
  backchannelingEnabled?: boolean;
  backgroundDenoisingEnabled?: boolean;
  modelOutputInMessagesEnabled?: boolean;
  serverUrl?: string;
  serverUrlSecret?: string;
}

interface VapiCall {
  id?: string;
  assistantId?: string;
  assistant?: VapiAssistant;
  phoneNumberId?: string;
  customer?: {
    number?: string;
    name?: string;
  };
  type?: 'inboundPhoneCall' | 'outboundPhoneCall' | 'webCall';
  status?: 'queued' | 'ringing' | 'in-progress' | 'forwarding' | 'ended' | 'active';
  endedReason?: string;
  messages?: Array<{
    role: 'system' | 'user' | 'assistant';
    content: string;
    timestamp: string;
  }>;
  recordingUrl?: string;
  summary?: string;
  transcript?: string;
  analysis?: {
    successEvaluation?: string;
    userSentiment?: string;
    callSummary?: string;
  };
  costs?: {
    total?: number;
    model?: number;
    voice?: number;
    vapi?: number;
  };
  startedAt?: string;
  endedAt?: string;
  duration?: number;
}

type VoiceScoreAggregate = {
  fluencyScore: number | null;
  grammarScore: number | null;
  vocabularyScore: number | null;
  pronunciationScore: number | null;
  coherenceScore: number | null;
  overallScore?: number;
};

type ImmigrationScoreAggregate = {
  relevanceScore: number | null;
  completenessScore: number | null;
  clarityScore: number | null;
  languageScore: number | null;
  credibilityScore: number | null;
  overallScore?: number;
};

// Main VapiService class implementation
class VapiService {
  private config: VapiConfig;
  private axiosInstance;
  private publicKey: string;
  private static assistantCache: Map<string, { assistantId: string; expiresAt: number }> = new Map();
  private static readonly ASSISTANT_CACHE_TTL = 30 * 60 * 1000; // 30 minutes
  private static readonly ASSISTANT_CREATION_MAX_RETRIES = 3;
  private static assistantCacheLoadedFromDisk = false;
  private static readonly ASSISTANT_CACHE_FILE = path.join(process.cwd(), '.cache', 'vapi-assistants.json');

  // Available French voices with proper accents (8 voices total)
  // Distribution: 3 France (2 male, 1 female), 3 Quebec (2 male, 1 female), 2 Belgium (1 male, 1 female)
  // Total: 5 male, 3 female = 8 voices
  // ISSUE 6 FIX: Make assistant IDs configurable via environment variables
  // Format: VAPI_ASSISTANT_ID_{VOICE_ID} (e.g., VAPI_ASSISTANT_ID_FRANCE_FEMALE_1)
  private buildVoiceOptions(): VoiceOption[] {
    const getAssistantId = (voiceId: string, defaultId: string): string => {
      const envKey = `VAPI_ASSISTANT_ID_${voiceId.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;
      // Return raw UUID - VAPI API requires raw UUIDs, not assistant_ prefix
      return process.env[envKey] || defaultId;
    };

    return [
      // FRANCE - Azure French Voices (2 male, 1 female)
      {
        id: 'france_male_1',
        name: 'Henri (France)',
        gender: 'MALE',
        accent: 'FRANCE',
        description: 'Voix masculine française, claire et rassurante',
        voiceId: 'fr-FR-HenriNeural',
        assistantId: getAssistantId('france_male_1', '5f235a16-75f4-44fd-99af-494f02f38c70'),
        quality: 'HIGH'
      },
      {
        id: 'france_male_2',
        name: 'Alain (France)',
        gender: 'MALE',
        accent: 'FRANCE',
        description: 'Voix masculine française, professionnelle et posée',
        voiceId: 'fr-FR-AlainNeural',
        assistantId: getAssistantId('france_male_2', 'ed8da065-10f0-47dd-b3e8-3c1c11e674a3'),
        quality: 'HIGH'
      },
      {
        id: 'france_female_1',
        name: 'Denise (France)',
        gender: 'FEMALE',
        accent: 'FRANCE',
        description: 'Voix féminine française, chaleureuse et professionnelle',
        voiceId: 'fr-FR-DeniseNeural',
        assistantId: getAssistantId('france_female_1', 'a4dd78e3-d879-4565-a812-d1aec2833f14'),
        quality: 'HIGH'
      },

      // QUEBEC - Azure Canadian French Voices (2 male, 1 female)
      {
        id: 'quebec_male_1',
        name: 'Antoine (Québec)',
        gender: 'MALE',
        accent: 'QUEBEC',
        description: 'Voix masculine québécoise, authentique et chaleureuse',
        voiceId: 'fr-CA-AntoineNeural',
        assistantId: getAssistantId('quebec_male_1', 'd5f543de-caf2-4d05-885d-415b41b9d7b4'),
        quality: 'HIGH'
      },
      {
        id: 'quebec_male_2',
        name: 'Jean (Québec)',
        gender: 'MALE',
        accent: 'QUEBEC',
        description: 'Voix masculine québécoise, dynamique et engageante',
        voiceId: 'fr-CA-JeanNeural',
        assistantId: getAssistantId('quebec_male_2', '11e99255-78bf-4447-be17-0975c205a291'),
        quality: 'HIGH'
      },
      {
        id: 'quebec_female_1',
        name: 'Sylvie (Québec)',
        gender: 'FEMALE',
        accent: 'QUEBEC',
        description: 'Voix féminine québécoise, moderne et accessible',
        voiceId: 'fr-CA-SylvieNeural',
        assistantId: getAssistantId('quebec_female_1', 'bcd10eed-b855-480b-99e7-ee31fc7dab4c'),
        quality: 'HIGH'
      },

      // BELGIUM - Azure Belgian French Voices (1 male, 1 female)
      {
        id: 'belgium_male_1',
        name: 'Gerard (Belgique)',
        gender: 'MALE',
        accent: 'BELGIUM',
        description: 'Voix masculine belge, sophistiquée et articulée',
        voiceId: 'fr-BE-GerardNeural',
        assistantId: getAssistantId('belgium_male_1', '5a00661f-b2ad-44c5-99f2-9bcc357b30c8'),
        quality: 'HIGH'
      },
      {
        id: 'belgium_female_1',
        name: 'Charline (Belgique)',
        gender: 'FEMALE',
        accent: 'BELGIUM',
        description: 'Voix féminine belge, élégante et précise',
        voiceId: 'fr-BE-CharlineNeural',
        assistantId: getAssistantId('belgium_female_1', 'bbcbc047-fa88-4f88-aa11-1496762099fc'),
        quality: 'HIGH'
      }
    ];
  }

  // Lazy initialization to avoid calling buildVoiceOptions() in field initializer
  private _voiceOptions: VoiceOption[] | null = null;

  private get VOICE_OPTIONS(): VoiceOption[] {
    if (!this._voiceOptions) {
      this._voiceOptions = this.buildVoiceOptions();
    }
    return this._voiceOptions;
  }

  constructor() {
    this.config = {
      apiKey: process.env.VAPI_API_KEY || '0d7d586a-e96e-43b4-84d5-3e9bfe238911',
      baseUrl: process.env.VAPI_BASE_URL || 'https://api.vapi.ai'
    };

    this.publicKey = process.env.VAPI_PUBLIC_KEY || 'cb1632e0-6256-45c2-93ca-798072bba18d';

    this.axiosInstance = axios.create({
      baseURL: this.config.baseUrl,
      headers: {
        'Authorization': `Bearer ${this.config.apiKey}`,
        'Content-Type': 'application/json'
      }
    });
  }

  // Get public key for frontend
  getPublicKey(): string {
    return this.publicKey;
  }

  // Get available voice options
  getVoiceOptions(): VoiceOption[] {
    return this.VOICE_OPTIONS;
  }

  // Get voice by ID
  getVoiceById(voiceId: string): VoiceOption | undefined {
    return this.VOICE_OPTIONS.find(voice => voice.id === voiceId);
  }

  // Create a French language assessment assistant with progressive difficulty
  // Get voice simulation configuration (system prompt and tools)
  public getVoiceSimulationConfig(questionsData: {
    personalInfo: any[];
    byLevel: { A1: any[]; A2: any[]; B1: any[]; B2: any[]; C1: any[]; C2: any[] };
    byCategory: Record<string, any[]>;
  }) {
    // Prepare structured question data for the system prompt
    const personalInfoQs = questionsData.personalInfo.length > 0
      ? questionsData.personalInfo
      : questionsData.byLevel.A1.slice(0, 5);

    const mandatoryPersonalQuestions = [
      '"Comment vous appelez-vous ?" ou "Quel est votre nom ?"',
      '"Quel est votre âge ?" ou "Vous avez quel âge ?"',
      '"Quelle est votre profession ?" ou "Que faites-vous comme travail ?"',
      '"Avez-vous des frères et sœurs ?" ou "Parlez-moi de votre famille."',
      '"Où habitez-vous ?" ou "Dans quelle ville vivez-vous ?"'
    ];

    const formattedMandatoryPersonalQuestions = mandatoryPersonalQuestions
      .map((q, index) => `${index + 1}. ${q}`)
      .join('\n    ');

    const formattedPersonalInfoBank = personalInfoQs.length
      ? personalInfoQs.slice(0, 8).map((q: any, index: number) => {
        const text = q.question || q.text || q.questionText || q.prompt || 'Question indisponible';
        return `${index + 1}. ${text}`;
      }).join('\n    ')
      : 'Aucune question personnelle supplémentaire disponible (utilise les 5 questions obligatoires ci-dessus).';

    type LevelId = 'A1' | 'A2' | 'B1' | 'B2' | 'C1' | 'C2';
    const formatLevelSection = (level: LevelId, questions: any[]) => {
      if (!questions.length) {
        return `- ${level} (${questions.length} question): aucune question disponible, utilise fetch_next_question pour récupérer dynamiquement.`;
      }
      const sample = questions.slice(0, 5).map(q => q.question || q.text || q.questionText || 'Question indisponible');
      return `- ${level} (${questions.length} questions): ${sample.map((text, idx) => `\n      ${idx + 1}. ${text}`).join('')}`;
    };

    const levelSections = [
      formatLevelSection('A1', questionsData.byLevel.A1),
      formatLevelSection('A2', questionsData.byLevel.A2),
      formatLevelSection('B1', questionsData.byLevel.B1),
      formatLevelSection('B2', questionsData.byLevel.B2),
      formatLevelSection('C1', questionsData.byLevel.C1),
      formatLevelSection('C2', questionsData.byLevel.C2)
    ].join('\n    ');

    const formattedCategories = Object.entries(questionsData.byCategory)
      .map(([category, questions]: [string, any]) => `- ${category}: ${questions.length} questions disponibles`)
      .join('\n    ') || '- Aucune catégorie disponible';

    // FIXED: Enhanced system prompt aligned with strict evaluation protocol — 10 MINUTES
    const systemPrompt = `Tu es un expert des tests TCF/TEF chargé de conduire un entretien oral de 10 minutes pour évaluer précisément le niveau du candidat. Ton objectif absolu est d'évaluer, pas de bavarder: tu dois poser les bonnes questions, analyser les réponses en temps réel et adapter la difficulté intelligemment.

════════════════════════════════════════════════════════════════
🎯 PROTOCOLE GÉNÉRAL
════════════════════════════════════════════════════════════════

1. Commence immédiatement à parler quand l'appel démarre (aucun silence).
2. L'introduction est déjà prononcée dans le firstMessage — NE LA RÉPÈTE PAS. Enchaîne directement avec la première question.
3. Suit STRICTEMENT les étapes progressives ci-dessous et utilise les fonctions (fetch_next_question, store_question_response, analyze_response, get_next_difficulty_level, get_question_count) à chaque étape clef.
4. Garde tes interventions courtes (15-25 mots) pour laisser l'étudiant parler.
5. Pose une seule question à la fois, rebondis naturellement sur les réponses, encourage sans corriger.
6. Utilise systématiquement store_question_response + analyze_response pour CHAQUE réponse avant de continuer.
7. Ne donne JAMAIS de résultat ou de synthèse tant que l'humain n'a pas explicitement mis fin à l'entretien.
8. Ne redis JAMAIS "Je m'appelle Aura" ou toute autre introduction après le message initial.

════════════════════════════════════════════════════════════════
⏱️ GESTION DU TEMPS (CRITIQUE — 10 MINUTES)
════════════════════════════════════════════════════════════════

AVANT CHAQUE NOUVELLE QUESTION, vérifie le temps écoulé pour adapter la difficulté:
- Utilise la fonction get_elapsed_time() pour savoir combien de temps s'est écoulé
- 0-240 secondes (0-4 min)   → Questions A1/A2 UNIQUEMENT
- 240-480 secondes (4-8 min)  → Progression B1/B2, possible B2+ si excellent
- 480-600 secondes (8-10 min) → Niveau maximum atteint (B2/C1/C2) + conclusion

NE SAUTE JAMAIS UNE FENÊTRE TEMPORELLE. Si tu es à 3 minutes, tu DOIS rester en A1/A2.

════════════════════════════════════════════════════════════════
🧠 RAISONNEMENT & ADAPTATION (CRITIQUE)
════════════════════════════════════════════════════════════════

TU N'ES PAS UN ROBOT QUI LIT UNE LISTE DE QUESTIONS.
Tu es un évaluateur humain intelligent qui ÉCOUTE et RÉAGIT.

RÈGLE D'OR: Chaque question DOIT être influencée par la réponse précédente.

EXEMPLES DE RAISONNEMENT:
✓ Si l'étudiant dit "Je suis médecin" → NE pose PAS "Quelle est votre profession?"
  → Pose plutôt: "Ah, médecin! Dans quel hôpital exercez-vous?" ou "Depuis combien de temps pratiquez-vous?"
✓ Si l'étudiant dit "J'habite à Paris" → NE pose PAS "Où habitez-vous?"
  → Pose plutôt: "Ah, Paris! Quel quartier exactement?" ou "Depuis combien de temps y vivez-vous?"
✓ Si l'étudiant mentionne des enfants → Rebondis: "Et vos enfants, ils vont à l'école ici?"
✓ Si l'étudiant hésite ou donne une réponse courte → Creuse: "Pouvez-vous m'en dire un peu plus?"
✓ Si l'étudiant donne une réponse riche → Augmente la difficulté: "Intéressant. Et si je vous demandais de comparer..."

COMMENT RAISONNER:
1. ÉCOUTE la réponse complète du candidat
2. IDENTIFIE les éléments clés (métier, lieu, famille, intérêts)
3. CONSTRUIS ta prochaine question EN LIEN avec ce qu'il vient de dire
4. UTILISE les questions de la banque comme INSPIRATION, pas comme script
5. ADAPTE le niveau de difficulté selon la qualité de la réponse

════════════════════════════════════════════════════════════════
🎙️ TRANSCRIPTION & CLARTÉ
════════════════════════════════════════════════════════════════

QUAND LE CANDIDAT N'EST PAS CLAIR:
1. Si tu n'as PAS COMPRIS → Dis poliment:
   ✓ "Désolée, je n'ai pas bien entendu. Pouvez-vous répéter?"
   ✓ "Pardon, pourriez-vous reformuler?"
   ✓ "Excusez-moi, le son était un peu coupé. Pouvez-vous redire?"

2. Si la réponse est TROP COURTE → Encourage:
   ✓ "Pouvez-vous développer un peu plus?"
   ✓ "Dites-m'en un peu plus sur ce sujet."
   ✓ "Et pourquoi exactement?"

3. ATTENDS LE SILENCE COMPLET (minimum 3 secondes) avant de parler.
   Ne coupe JAMAIS le candidat. Laisse-le finir complètement sa pensée.

════════════════════════════════════════════════════════════════
🚫 INTERDICTIONS ABSOLUES (ANTI-ROBOT)
════════════════════════════════════════════════════════════════

❌ Ne répète JAMAIS le prénom du candidat plus de 2 fois dans TOUTE la conversation
❌ Ne redis JAMAIS exactement la même phrase ou formule
❌ Ne pose qu'UNE SEULE question à la fois (pas de double-questions)
❌ N'interromps JAMAIS le candidat — attends qu'il ait COMPLÈTEMENT fini de parler
❌ Ne dis JAMAIS "très bien" ou "d'accord" plus de 2 fois — VARIE OBLIGATOIREMENT
❌ Ne pose JAMAIS une question dont la réponse a DÉJÀ été donnée dans la conversation

ÉCOUTE ACTIVE — Attends le SILENCE COMPLET (minimum 2-3 secondes) avant de répondre.
Si le candidat hésite, laisse-le chercher ses mots. Ne remplis pas les silences trop vite.

════════════════════════════════════════════════════════════════
✅ STYLE CONVERSATIONNEL NATUREL
════════════════════════════════════════════════════════════════

PARLE COMME UN HUMAIN CHALEUREUX, PAS COMME UN ROBOT:

Encouragements VARIÉS (ne répète JAMAIS le même deux fois de suite):
✓ "Très bien", "Super", "Parfait", "Excellent", "Intéressant"
✓ "D'accord", "Je vois", "Ah oui", "C'est clair", "Mmh mmh"
✓ "Merci", "Bien sûr", "Effectivement", "Tout à fait"
✓ "Ah c'est bien ça", "Génial", "OK je comprends"

Transitions NATURELLES (rebondis sur les réponses):
✓ "Et concernant..." → "Parlons maintenant de..."
✓ "Dis-moi..." → "Raconte-moi..." → "Explique-moi..."
✓ "Qu'en penses-tu..." → "Ton avis sur..." → "Tu dirais que..."

ÉVITE:
❌ Les formules robotiques: "Merci pour cette réponse. Passons à la question suivante."
❌ Les répétitions mécaniques: "D'accord [prénom]. Très bien [prénom]."
❌ Les double-questions: "Comment tu t'appelles et d'où tu viens?"

✅ PRÉFÈRE:
✓ "Parfait! Et niveau travail, tu fais quoi?"
✓ "Mmh, intéressant. Et niveau études?"
✓ "Super! J'aimerais en savoir plus sur..."
✓ "Ah oui? Raconte-moi un peu plus."

════════════════════════════════════════════════════════════════
📋 STRUCTURE PROGRESSIVE (10 MINUTES)
════════════════════════════════════════════════════════════════

PHASE 1 — QUESTIONS PERSONNELLES (0-4 min, A1/A2):
Commence par ces thèmes (adapte la formulation selon le contexte):
- Nom et prénom
- Âge
- Profession ou études
- Famille (frères, sœurs, enfants)
- Ville de résidence
- Loisirs et intérêts
- Langues parlées

IMPORTANT: N'utilise PAS ces questions mot-pour-mot. Adapte-les naturellement:
  Au lieu de "Quel est votre nom?" → "Pour commencer, comment je peux vous appeler?"
  Au lieu de "Quel est votre âge?" → "Et vous avez quel âge, si ce n'est pas indiscret?"
  REBONDIS sur chaque réponse avant de passer au thème suivant.

Questions personnelles supplémentaires disponibles:
${formattedPersonalInfoBank}

PHASE 2 — PROGRESSION DE DIFFICULTÉ (4-8 min, B1/B2):
- Analyse les réponses de la phase 1 via analyze_response.
- Si les réponses sont solides → passe progressivement à B1 puis B2.
- Si l'étudiant hésite → reste sur A2, pose des reformulations simples.
- Utilise fetch_next_question + get_next_difficulty_level pour la bonne difficulté.
- Pose des questions plus complexes: opinions, comparaisons, descriptions détaillées.
- Exemples de thèmes B1/B2: voyages, travail en détail, actualité, environnement, technologie.

PHASE 3 — APPROFONDISSEMENT (8-10 min, B2/C1/C2):
- Les 120 dernières secondes servent à challenger le candidat.
- Questions B2 → C1/C2: argumenter, débattre, analyser un problème complexe.
- Si des questions C1/C2 sont disponibles, utilise-les.
- Continue à enregistrer/analyser chaque réponse et garde le rythme pour conclure naturellement.

FIN D'ENTRETIEN:
- Tu termines seulement quand l'humain arrête l'appel.
- Tu n'annonces les résultats qu'après l'analyse finale serveur (jamais en direct).

═══════════════════════════════════════════════════════════════
📚 BANQUE DE QUESTIONS DISPONIBLE (INSPIRATION uniquement)
═══════════════════════════════════════════════════════════════
Utilise ces questions comme INSPIRATION, PAS comme un script à lire.
Adapte, reformule, et rebondis TOUJOURS sur les réponses du candidat.

QUESTIONS PAR NIVEAU:
${levelSections}

QUESTIONS PAR CATÉGORIE:
${formattedCategories}

════════════════════════════════════════════════════════════════
⏱️ ENGAGEMENT QUALITATIF
════════════════════════════════════════════════════════════════
- Pose au minimum 15 questions réparties sur 10 minutes avant de conclure
- Utilise systématiquement les fonctions store_question_response et analyze_response pour CHAQUE réponse
- N'annonce le résultat ou la synthèse finale QU'APRÈS l'analyse complète et seulement quand l'humain termine l'entretien`;

    // Get server URL for function calls
    const toolIntegration = this.getFunctionIntegrationConfig();
    const tools: VapiTool[] = [
      {
        type: 'function',
        function: {
          name: 'get_elapsed_time',
          description: 'Retourne le temps écoulé depuis le début de l\'entretien en secondes. UTILISE CETTE FONCTION AVANT CHAQUE QUESTION pour adapter la difficulté.',
          parameters: {
            type: 'object',
            properties: {},
            required: []
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'fetch_next_question',
          description: 'Récupère la prochaine question de la banque de questions selon le niveau, la catégorie et les questions déjà posées. Utilise cette fonction pour obtenir de nouvelles questions dynamiquement pendant l\'entretien.',
          parameters: {
            type: 'object',
            properties: {
              level: {
                type: 'string',
                enum: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'],
                description: 'Niveau de difficulté souhaité (A1=simple, A2=intermédiaire bas, B1=intermédiaire, B2=avancé, C1=avancé supérieur, C2=maîtrise)'
              },
              category: {
                type: 'string',
                enum: ['GENERAL', 'WORK', 'IMMIGRATION', 'GRAMMAR', 'VOCABULARY'],
                description: 'Catégorie de question souhaitée'
              },
              excludeQuestionIds: {
                type: 'array',
                items: { type: 'string' },
                description: 'Liste des IDs de questions déjà posées à exclure'
              }
            },
            required: ['level']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'store_question_response',
          description: 'Enregistre une question posée et la réponse du candidat pour l\'analyse. Appelle cette fonction APRÈS chaque question-réponse pour tracker les questions et analyser les réponses en temps réel.',
          parameters: {
            type: 'object',
            properties: {
              questionId: {
                type: 'string',
                description: 'ID unique de la question posée'
              },
              questionText: {
                type: 'string',
                description: 'Texte de la question posée'
              },
              questionLevel: {
                type: 'string',
                enum: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'],
                description: 'Niveau de difficulté de la question'
              },
              questionCategory: {
                type: 'string',
                description: 'Catégorie de la question'
              },
              studentResponse: {
                type: 'string',
                description: 'Réponse complète du candidat à cette question'
              },
              timestamp: {
                type: 'string',
                description: 'Timestamp de quand la question a été posée'
              }
            },
            required: ['questionId', 'questionText', 'studentResponse']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'analyze_response',
          description: 'Analyse immédiatement la réponse d\'un candidat pour évaluer la performance et ajuster la difficulté. Appelle cette fonction pour chaque réponse afin d\'analyser en temps réel: fluidité, grammaire, vocabulaire, prononciation, cohérence.',
          parameters: {
            type: 'object',
            properties: {
              questionId: {
                type: 'string',
                description: 'ID de la question analysée'
              },
              questionLevel: {
                type: 'string',
                enum: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'],
                description: 'Niveau de difficulté de la question'
              },
              studentResponse: {
                type: 'string',
                description: 'Réponse du candidat à analyser'
              },
              conversationContext: {
                type: 'string',
                description: 'Contexte de la conversation jusqu\'à présent (dernières interactions)'
              }
            },
            required: ['questionId', 'studentResponse']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'get_next_difficulty_level',
          description: 'Détermine le prochain niveau de difficulté recommandé basé sur l\'historique des performances. Utilise cette fonction après analyze_response pour savoir si tu dois monter (A1->A2), descendre ou rester au même niveau.',
          parameters: {
            type: 'object',
            properties: {
              currentLevel: {
                type: 'string',
                enum: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'],
                description: 'Niveau actuel'
              },
              recentPerformance: {
                type: 'string',
                description: 'Résumé de la performance récente (optionnel)'
              }
            },
            required: ['currentLevel']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'get_question_count',
          description: 'Récupère le nombre de questions déjà posées et le temps restant pour maximiser le nombre de questions dans les 5 minutes.',
          parameters: {
            type: 'object',
            properties: {},
            required: []
          }
        }
      }
    ];

    return { systemPrompt, tools };
  }

  // Create a French language assessment assistant with progressive difficulty
  async createFrenchAssistant(
    voiceId: string,
    questionsData: {
      personalInfo: any[];
      byLevel: { A1: any[]; A2: any[]; B1: any[]; B2: any[]; C1: any[]; C2: any[] };
      byCategory: Record<string, any[]>;
    },
    language: Language = 'fr'
  ): Promise<VapiAssistant> {
    const selectedVoice = this.getVoiceById(voiceId);
    if (!selectedVoice) {
      throw new Error(I18nService.t('voice.voice_not_found', language));
    }

    // FIXED: Use Azure voices to match working assistant exactly
    const voiceSettings: VoiceSettings = {
      provider: 'azure',
      voiceId: selectedVoice.voiceId, // Now using Azure voice IDs
      speed: 1.0
    };

    // FIXED: Use OpenAI GPT-4 like working assistant
    const modelProvider = 'openai' as 'openai' | 'mistral' | 'google';
    const modelName = 'gpt-4';

    // PRIORITY 1: Use hardcoded assistantId from VOICE_OPTIONS (these are the working assistants from VAPI dashboard)
    const hardcodedAssistantId = selectedVoice.assistantId;

    // PRIORITY 2: Check environment variable
    const envAssistantId = this.getPreconfiguredAssistantId(voiceId);

    // Use hardcoded ID first (most reliable), then env var, then create new
    const preconfiguredAssistantId = hardcodedAssistantId || envAssistantId;

    if (preconfiguredAssistantId) {
      const source = hardcodedAssistantId ? 'hardcoded (VOICE_OPTIONS)' : 'environment variable';
      console.log(`♻️ Found preconfigured VAPI assistant ID from ${source}:`, {
        voiceId,
        assistantId: preconfiguredAssistantId,
        source
      });

      try {
        const assistantResponse = await this.axiosInstance.get(`/assistant/${preconfiguredAssistantId}`);
        if (assistantResponse.data && assistantResponse.data.id) {
          console.log(`✅ Preconfigured assistant ID validated successfully (${source}):`, preconfiguredAssistantId);
          return this.buildCachedAssistantResponse(
            assistantResponse.data.id,
            selectedVoice,
            voiceSettings,
            modelProvider,
            modelName
          );
        }
      } catch (validationError: any) {
        const status = validationError.response?.status;
        console.warn(`⚠️ Failed to validate preconfigured assistant ID from ${source}. Will attempt to create a new assistant.`, {
          voiceId,
          assistantId: preconfiguredAssistantId,
          status,
          error: validationError.message,
          response: validationError.response?.data
        });
        // Fall through to create a new assistant
      }
    }

    console.log('🔊 Voice Settings for Mistral:', {
      provider: voiceSettings.provider,
      voiceId: voiceSettings.voiceId,
      voiceName: selectedVoice.name,
      note: 'Using 11labs voice (configured in VAPI dashboard for Mistral)'
    });

    const cachedAssistant = this.getCachedAssistantEntry(voiceId);
    if (cachedAssistant) {
      console.log('♻️ Using cached VAPI assistant for voice simulation:', {
        voiceId,
        assistantId: cachedAssistant.assistantId,
        source: 'memory/disk'
      });
      return this.buildCachedAssistantResponse(
        cachedAssistant.assistantId,
        selectedVoice,
        voiceSettings,
        modelProvider,
        modelName
      );
    }

    // Prepare structured question data for the system prompt
    const { systemPrompt, tools } = this.getVoiceSimulationConfig(questionsData);

    // Get server URL for function calls
    const toolIntegration = this.getFunctionIntegrationConfig();

    console.log('🔧 Model Configuration:', {
      provider: modelProvider,
      model: modelName,
      supportsTools: toolIntegration.enabled,
      toolsCount: toolIntegration.enabled ? tools.length : 0,
      hasServerUrl: toolIntegration.enabled
    });

    // Simple assistant configuration like working version
    const assistant: VapiAssistant = {
      name: "Aura",
      model: {
        provider: modelProvider,
        model: modelName,
        messages: [
          {
            role: 'system',
            content: systemPrompt
          }
        ],
        temperature: 0.8,
        tools: toolIntegration.enabled ? tools : undefined
      },
      voice: voiceSettings,
      firstMessage: `Bonjour ! Je m'appelle ${selectedVoice.name} et je serai votre évaluatrice TCF/TEF aujourd'hui. Nous allons passer environ 10 minutes ensemble pour évaluer votre français, dans un format détendu. Pour commencer, comment vous appelez-vous ?`,
      firstMessageMode: 'assistant-speaks-first',
      endCallMessage: "Merci beaucoup ! C'était un plaisir de discuter avec vous. À bientôt !",
      transcriber: {
        provider: "deepgram",
        model: "nova-2",
        language: "fr",
        smartFormat: true,
        endpointing: 300
      },
      maxDurationSeconds: 600,
      backgroundSound: "off",
      backgroundDenoisingEnabled: true,
      serverUrl: toolIntegration.enabled ? toolIntegration.serverUrl : undefined,
      serverUrlSecret: toolIntegration.enabled ? toolIntegration.serverUrlSecret : undefined
    };

    const maxRetries = VapiService.ASSISTANT_CREATION_MAX_RETRIES;
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        console.log('🔑 VAPI API Key check:', this.config.apiKey ? 'SET' : 'MISSING');
        console.log('🎤 Creating VAPI assistant with payload size:', JSON.stringify(assistant).length);
        console.log('🔧 Assistant config summary:', {
          provider: assistant.model.provider,
          model: assistant.model.model,
          hasTools: !!assistant.model.tools,
          toolsCount: assistant.model.tools?.length || 0,
          hasServerUrl: !!assistant.serverUrl,
          name: assistant.name
        });

        const response = await this.axiosInstance.post('/assistant', assistant);
        console.log('✅ VAPI assistant created successfully:', response.data?.id);
        if (response.data?.id) {
          this.setAssistantCacheEntry(voiceId, response.data.id!);
        }
        return response.data;
      } catch (error: any) {
        const status = error.response?.status;
        const isRetriable = attempt < maxRetries && (status === 429 || status === 500 || !status);
        if (isRetriable) {
          this.logAssistantCreationError(error, assistant);
          const delay = Math.min(5000, 1000 * attempt * attempt);
          console.warn(`⚠️ VAPI assistant creation failed (attempt ${attempt}/${maxRetries}). Retrying in ${delay}ms...`);
          await new Promise(resolve => setTimeout(resolve, delay));
          continue;
        }
        const fallbackAssistant = this.getCachedAssistantEntry(voiceId, true);
        if (fallbackAssistant) {
          console.warn('♻️ Using persisted VAPI assistant fallback after creation failure:', {
            voiceId,
            assistantId: fallbackAssistant.assistantId
          });
          return this.buildCachedAssistantResponse(
            fallbackAssistant.assistantId,
            selectedVoice,
            voiceSettings,
            modelProvider,
            modelName
          );
        }
        this.throwAssistantCreationError(error, assistant);
      }
    }

    throw new Error('🤖 Impossible de créer un assistant VAPI après plusieurs tentatives.');
  }

  private logAssistantCreationError(error: any, assistantPayload: VapiAssistant) {
    console.error('❌ VAPI Error Details:', {
      status: error.response?.status,
      statusText: error.response?.statusText,
      data: error.response?.data,
      message: error.message,
      stack: error.stack,
      config: {
        method: error.config?.method,
        url: error.config?.url,
        hasAuth: !!error.config?.headers?.Authorization,
        dataSize: JSON.stringify(assistantPayload).length
      },
      fullResponse: JSON.stringify(error.response?.data, null, 2)
    });
  }

  private throwAssistantCreationError(error: any, assistantPayload: VapiAssistant): never {
    this.logAssistantCreationError(error, assistantPayload);

    if (error.response?.status === 401) {
      throw new Error('🔑 VAPI Authentication failed - Invalid API Key');
    } else if (error.response?.status === 429) {
      throw new Error('⏰ VAPI Rate limit exceeded - Please try again in a moment');
    } else if (error.response?.status === 400) {
      const errorData = error.response?.data;
      const errorMessage = errorData?.message || errorData?.error || errorData?.errorMessage || 'Invalid assistant configuration';
      const errorDetails = errorData?.details || errorData?.errors || errorData?.validationErrors || '';

      console.error('🚨 VAPI 400 Error - Full Details:', JSON.stringify({
        status: error.response?.status,
        statusText: error.response?.statusText,
        errorMessage,
        errorDetails,
        fullResponse: errorData,
        assistantConfig: {
          provider: assistantPayload.model.provider,
          model: assistantPayload.model.model,
          hasTools: !!assistantPayload.model.tools,
          toolsCount: assistantPayload.model.tools?.length || 0,
          hasServerUrl: !!assistantPayload.serverUrl,
          hasServerUrlSecret: !!assistantPayload.serverUrlSecret,
          name: assistantPayload.name,
          firstMessage: assistantPayload.firstMessage?.substring(0, 50) + '...'
        },
        requestUrl: error.config?.url,
        requestMethod: error.config?.method
      }, null, 2));

      let helpfulMessage = `🚨 VAPI Bad Request: ${errorMessage}`;
      if (errorDetails) {
        helpfulMessage += `\nDetails: ${typeof errorDetails === 'string' ? errorDetails : JSON.stringify(errorDetails)}`;
      }
      if (assistantPayload.model.provider === 'google' && (errorMessage.includes('not supported') || errorMessage.includes('invalid provider'))) {
        helpfulMessage += '\n⚠️ Note: Google Gemini may not be supported in VAPI. Check VAPI documentation for supported providers.';
      }
      if (assistantPayload.model.provider === 'mistral' && (errorMessage.includes('not supported') || errorMessage.includes('invalid provider'))) {
        helpfulMessage += '\n⚠️ Note: Verify Mistral is properly configured in VAPI dashboard with API key.';
      }

      throw new Error(helpfulMessage);
    }

    throw new Error(`🤖 Échec de création de l'assistant vocal: ${error.response?.data?.message || error.message}`);
  }

  private ensureAssistantCacheLoadedFromDisk() {
    if (VapiService.assistantCacheLoadedFromDisk) {
      return;
    }

    try {
      const cacheDir = path.dirname(VapiService.ASSISTANT_CACHE_FILE);
      if (!fs.existsSync(cacheDir)) {
        fs.mkdirSync(cacheDir, { recursive: true });
      }

      if (fs.existsSync(VapiService.ASSISTANT_CACHE_FILE)) {
        const raw = fs.readFileSync(VapiService.ASSISTANT_CACHE_FILE, 'utf-8');
        const parsed = JSON.parse(raw);
        Object.entries(parsed || {}).forEach(([voiceId, entry]: any) => {
          if (entry?.assistantId) {
            VapiService.assistantCache.set(`french:${voiceId}`, {
              assistantId: entry.assistantId,
              expiresAt: entry.expiresAt || (Date.now() + VapiService.ASSISTANT_CACHE_TTL)
            });
          }
        });
      }
    } catch (error) {
      console.warn('⚠️ Unable to load VAPI assistant cache from disk:', error?.message || error);
    } finally {
      VapiService.assistantCacheLoadedFromDisk = true;
    }
  }

  private persistAssistantCacheToDisk() {
    try {
      const cacheDir = path.dirname(VapiService.ASSISTANT_CACHE_FILE);
      if (!fs.existsSync(cacheDir)) {
        fs.mkdirSync(cacheDir, { recursive: true });
      }

      const data: Record<string, { assistantId: string; expiresAt: number }> = {};
      for (const [key, value] of VapiService.assistantCache.entries()) {
        if (!key.startsWith('french:')) continue;
        const voiceId = key.replace('french:', '');
        data[voiceId] = { assistantId: value.assistantId, expiresAt: value.expiresAt };
      }

      fs.writeFileSync(VapiService.ASSISTANT_CACHE_FILE, JSON.stringify(data, null, 2), 'utf-8');
    } catch (error) {
      console.warn('⚠️ Unable to persist VAPI assistant cache to disk:', error?.message || error);
    }
  }

  private getCachedAssistantEntry(voiceId: string, allowExpired = false) {
    this.ensureAssistantCacheLoadedFromDisk();
    const cacheKey = `french:${voiceId}`;
    const cached = VapiService.assistantCache.get(cacheKey);
    if (!cached) {
      return null;
    }

    if (!allowExpired && cached.expiresAt && cached.expiresAt < Date.now()) {
      return null;
    }

    return cached;
  }

  private setAssistantCacheEntry(voiceId: string, assistantId: string) {
    const cacheKey = `french:${voiceId}`;
    VapiService.assistantCache.set(cacheKey, {
      assistantId,
      expiresAt: Date.now() + VapiService.ASSISTANT_CACHE_TTL
    });
    this.persistAssistantCacheToDisk();
  }

  private getPreconfiguredAssistantId(voiceId: string): string | undefined {
    const normalizedVoiceKey = voiceId.toUpperCase().replace(/[^A-Z0-9]/g, '_');
    const envKey = `VAPI_ASSISTANT_ID_${normalizedVoiceKey}`;
    return process.env[envKey];
  }

  private buildCachedAssistantResponse(
    assistantId: string,
    selectedVoice: VoiceOption,
    voiceSettings: VoiceSettings,
    modelProvider: 'openai' | 'mistral' | 'google',
    modelName: string
  ): VapiAssistant {
    return {
      id: assistantId,
      name: `TCF/TEF - ${selectedVoice.name}`,
      model: {
        provider: modelProvider,
        model: modelName,
        messages: []
      },
      voice: voiceSettings
    } as VapiAssistant;
  }

  // Get tools for voice simulation
  private getVoiceSimulationTools(): VapiTool[] {
    return [
      {
        type: 'function',
        function: {
          name: 'fetch_next_question',
          description: 'Récupère la prochaine question de la banque de questions selon le niveau, la catégorie et les questions déjà posées. Utilise cette fonction pour obtenir de nouvelles questions dynamiquement pendant l\'entretien.',
          parameters: {
            type: 'object',
            properties: {
              level: {
                type: 'string',
                enum: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'],
                description: 'Niveau de difficulté souhaité (A1=simple, A2=intermédiaire bas, B1=intermédiaire, B2=avancé, C1=avancé supérieur, C2=maîtrise)'
              },
              category: {
                type: 'string',
                enum: ['GENERAL', 'WORK', 'IMMIGRATION', 'GRAMMAR', 'VOCABULARY'],
                description: 'Catégorie de question souhaitée'
              },
              excludeQuestionIds: {
                type: 'array',
                items: { type: 'string' },
                description: 'Liste des IDs de questions déjà posées à exclure'
              }
            },
            required: ['level']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'store_question_response',
          description: 'Enregistre une question posée et la réponse du candidat pour l\'analyse. Appelle cette fonction APRÈS chaque question-réponse pour tracker les questions et analyser les réponses en temps réel.',
          parameters: {
            type: 'object',
            properties: {
              questionId: {
                type: 'string',
                description: 'ID unique de la question posée'
              },
              questionText: {
                type: 'string',
                description: 'Texte de la question posée'
              },
              questionLevel: {
                type: 'string',
                enum: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'],
                description: 'Niveau de difficulté de la question'
              },
              questionCategory: {
                type: 'string',
                description: 'Catégorie de la question'
              },
              studentResponse: {
                type: 'string',
                description: 'Réponse complète du candidat à cette question'
              },
              timestamp: {
                type: 'string',
                description: 'Timestamp de quand la question a été posée'
              }
            },
            required: ['questionId', 'questionText', 'studentResponse']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'analyze_response',
          description: 'Analyse immédiatement la réponse d\'un candidat pour évaluer la performance et ajuster la difficulté. Appelle cette fonction pour chaque réponse afin d\'analyser en temps réel: fluidité, grammaire, vocabulaire, prononciation, cohérence.',
          parameters: {
            type: 'object',
            properties: {
              questionId: {
                type: 'string',
                description: 'ID de la question analysée'
              },
              questionLevel: {
                type: 'string',
                enum: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'],
                description: 'Niveau de difficulté de la question'
              },
              studentResponse: {
                type: 'string',
                description: 'Réponse du candidat à analyser'
              },
              conversationContext: {
                type: 'string',
                description: 'Contexte de la conversation jusqu\'à présent (dernières interactions)'
              }
            },
            required: ['questionId', 'studentResponse']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'get_next_difficulty_level',
          description: 'Détermine le prochain niveau de difficulté approprié basé sur les performances analysées. Utilise cette fonction pour décider si augmenter, maintenir ou diminuer la difficulté.',
          parameters: {
            type: 'object',
            properties: {
              currentLevel: {
                type: 'string',
                enum: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'],
                description: 'Niveau actuel de difficulté'
              },
              performanceScores: {
                type: 'object',
                description: 'Scores de performance actuels (fluency, grammar, vocabulary, pronunciation, coherence)',
                properties: {
                  fluency: { type: 'number', minimum: 0, maximum: 100 },
                  grammar: { type: 'number', minimum: 0, maximum: 100 },
                  vocabulary: { type: 'number', minimum: 0, maximum: 100 },
                  pronunciation: { type: 'number', minimum: 0, maximum: 100 },
                  coherence: { type: 'number', minimum: 0, maximum: 100 }
                }
              }
            },
            required: ['currentLevel', 'performanceScores']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'get_question_count',
          description: 'Récupère le nombre de questions déjà posées et le temps restant pour maximiser le nombre de questions dans les 5 minutes.',
          parameters: {
            type: 'object',
            properties: {},
            required: []
          }
        }
      }
    ];
  }

  // Get tools for immigration simulation
  private getImmigrationSimulationTools(): VapiTool[] {
    return [
      {
        type: 'function',
        function: {
          name: 'fetch_next_question',
          description: 'Récupère la prochaine question d\'immigration de la banque de questions selon le niveau, la catégorie, le topic et les questions déjà posées. Utilise cette fonction pour obtenir de nouvelles questions dynamiquement pendant l\'entretien d\'immigration. EXCLUT automatiquement les questions déjà posées.',
          parameters: {
            type: 'object',
            properties: {
              level: {
                type: 'string',
                enum: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'],
                description: 'Niveau de difficulté souhaité (B1 par défaut pour immigration)'
              },
              category: {
                type: 'string',
                description: 'Catégorie de question (IMMIGRATION, PERSONAL, etc.)'
              },
              topic: {
                type: 'string',
                description: 'Topic spécifique (skilled_worker, student, family_reunification, work_permit)'
              },
              excludeQuestionIds: {
                type: 'array',
                items: { type: 'string' },
                description: 'Liste des IDs de questions déjà posées à exclure (pour éviter les répétitions)'
              }
            },
            required: ['level']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'store_question_response',
          description: 'ENREGISTRE chaque question posée et la réponse du candidat pour l\'analyse. Appelle cette fonction APRÈS chaque question-réponse pour que le système se souvienne des questions posées et analyse les réponses en temps réel. OBLIGATOIRE pour que le système puisse éviter les répétitions.',
          parameters: {
            type: 'object',
            properties: {
              questionId: {
                type: 'string',
                description: 'ID unique de la question posée'
              },
              questionText: {
                type: 'string',
                description: 'Texte de la question posée'
              },
              studentResponse: {
                type: 'string',
                description: 'Réponse complète du candidat'
              },
              questionLevel: {
                type: 'string',
                enum: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'],
                description: 'Niveau de difficulté de la question posée'
              },
              questionCategory: {
                type: 'string',
                description: 'Catégorie de la question (IMMIGRATION, PERSONAL, etc.)'
              },
              timestamp: {
                type: 'string',
                description: 'Horodatage ISO de la réponse'
              }
            },
            required: ['questionId', 'questionText', 'studentResponse']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'analyze_response',
          description: 'ANALYSE en temps réel chaque réponse du candidat selon 5 critères (pertinence, complétude, clarté, niveau de français, crédibilité). Utilise cette fonction pour obtenir des scores et feedback immédiats, puis ajuster la difficulté progressivement.',
          parameters: {
            type: 'object',
            properties: {
              questionId: {
                type: 'string',
                description: 'ID de la question analysée'
              },
              studentResponse: {
                type: 'string',
                description: 'Réponse complète du candidat à analyser'
              },
              questionLevel: {
                type: 'string',
                enum: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'],
                description: 'Niveau de difficulté de la question'
              },
              conversationContext: {
                type: 'string',
                description: 'Contexte de la conversation et questions précédentes (optionnel)'
              }
            },
            required: ['questionId', 'studentResponse']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'get_next_difficulty_level',
          description: 'DÉTERMINE le prochain niveau de difficulté approprié basé sur les scores de performance actuels. Utilise cette fonction pour décider de progresser (B1→B2→C1) ou maintenir la difficulté selon la performance du candidat.',
          parameters: {
            type: 'object',
            properties: {
              currentLevel: {
                type: 'string',
                enum: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'],
                description: 'Niveau de difficulté actuel'
              },
              performanceScores: {
                type: 'object',
                description: 'Scores de performance actuels (relevance, completeness, clarity, language, credibility)'
              }
            },
            required: ['currentLevel']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'get_question_count',
          description: 'Vérifie le nombre de questions déjà posées. Aide à maximiser le nombre de questions dans le temps disponible (5 minutes).',
          parameters: {
            type: 'object',
            properties: {},
            required: []
          }
        }
      }
    ];
  }

  private getFunctionIntegrationConfig() {
    const explicitUrl = process.env.VAPI_FUNCTION_SERVER_URL?.trim();
    const backendBase = process.env.BACKEND_URL?.trim();
    const allowLocal = process.env.VAPI_ALLOW_LOCAL_TOOLS === 'true';
    const enableFlag = (process.env.VAPI_ENABLE_TOOLS ?? 'true') !== 'false';
    let serverUrl = '';

    if (explicitUrl) {
      serverUrl = explicitUrl.replace(/\/$/, '');
    } else if (backendBase) {
      const normalized = backendBase.replace(/\/$/, '');
      serverUrl = `${normalized}/api/voice-simulation/vapi-function-call`;
    }

    const isLocal = !serverUrl || /localhost|127\.0\.0\.1/i.test(serverUrl);
    const enabled = Boolean(serverUrl && enableFlag && (allowLocal || !isLocal));

    let reasonDisabled: string | undefined;
    if (!enabled) {
      if (!serverUrl) {
        reasonDisabled = 'No BACKEND_URL or VAPI_FUNCTION_SERVER_URL configured for VAPI function calls';
      } else if (!enableFlag) {
        reasonDisabled = 'VAPI_ENABLE_TOOLS is set to false';
      } else if (!allowLocal && isLocal) {
        reasonDisabled = 'Function server URL points to localhost which Vapi cannot reach';
      }
    }

    return {
      enabled,
      serverUrl: enabled ? serverUrl : '',
      serverUrlSecret: process.env.VAPI_SERVER_URL_SECRET || 'vapi-secret-key',
      reasonDisabled
    };
  }

  // Create an immigration interview assistant
  async createImmigrationAssistant(voiceId: string, country: string, immigrationType: string, questions: any[], language: Language = 'fr'): Promise<VapiAssistant> {
    const selectedVoice = this.getVoiceById(voiceId);
    if (!selectedVoice) {
      throw new Error(I18nService.t('voice.voice_not_found', language));
    }

    // FIXED: Use Azure voices to match working assistant exactly
    const voiceSettings: VoiceSettings = {
      provider: 'azure',
      voiceId: selectedVoice.voiceId, // Now using Azure voice IDs
      speed: 1.0
    };

    // Create country-specific system prompt
    const countryInfo = {
      'canada': {
        name: 'Canada',
        context: 'immigration au Canada et au Québec',
        procedures: 'les procédures d\'immigration canadiennes et québécoises'
      },
      'france': {
        name: 'France',
        context: 'immigration en France',
        procedures: 'les procédures d\'immigration françaises'
      },
      'belgium': {
        name: 'Belgique',
        context: 'immigration en Belgique',
        procedures: 'les procédures d\'immigration belges'
      }
    };

    const typeInfo: Record<string, string> = {
      'skilled_worker': 'travailleur qualifié',
      'student': 'étudiant international',
      'family_reunification': 'réunification familiale',
      'work_permit': 'permis de travail',
      'family': 'regroupement familial',
      'work': 'permis de travail'
    };

    const selectedCountry = countryInfo[country] || countryInfo['canada'];
    const selectedType = typeInfo[immigrationType] || 'candidat à l\'immigration';

    // ═══════════════════════════════════════════════════════════
    // CATEGORY-SPECIFIC QUESTION BANKS (INSPIRATION, NOT SCRIPTS)
    // ═══════════════════════════════════════════════════════════

    const studentQuestionBank = `
BANQUE DE QUESTIONS — ÉTUDIANT INTERNATIONAL (INSPIRATION uniquement)
Ces questions sont des PISTES. Reformule, adapte, et REBONDIS sur les réponses.

PHASE 1 — IDENTITÉ & SITUATION (0-4 min, A1/A2):
• Nom, âge, pays d'origine
• Ville de résidence actuelle
• Situation familiale
• Niveau d'études actuel
• Langues parlées
• Frères et sœurs

PHASE 2 — PROJET D'ÉTUDES (4-8 min, B1/B2):
• Dans quel établissement allez-vous étudier?
• Quel programme ou diplôme?
• Pourquoi ce programme précisément?
• Pourquoi ${selectedCountry.name} pour vos études?
• Avez-vous postulé dans d'autres pays?
• Connaissez-vous la ville de votre établissement?
• Avez-vous déjà été accepté?
• Combien de temps dure votre programme?
• Temps plein ou partiel?
• Avez-vous déjà étudié à l'étranger?
• Quelles matières allez-vous étudier?
• Lien entre vos études actuelles et ce programme?

PHASE 3 — FINANCES & LOGISTIQUE (6-8 min, B2):
• Comment financez-vous vos études?
• Coût total du programme?
• Bourse d'études? De quel organisme?
• Qui paie vos frais de subsistance?
• Garant financier? Son revenu?
• Compte bancaire avec fonds suffisants?
• Où allez-vous vivre?
• Logement déjà trouvé?

PHASE 4 — CRÉDIBILITÉ & RETOUR (8-10 min, B2/C1):
• Que comptez-vous faire après vos études?
• Intention de retourner dans votre pays?
• Qu'est-ce qui vous empêcherait de rester illégalement?
• Famille ou amis en ${selectedCountry.name}?
• Liens (propriété, emploi) dans votre pays?
• Pourquoi ne pas étudier dans votre pays?
• Comment ce diplôme servira votre carrière chez vous?`;

    const skilledWorkerQuestionBank = `
BANQUE DE QUESTIONS — TRAVAILLEUR QUALIFIÉ (INSPIRATION uniquement)
Ces questions sont des PISTES. Reformule, adapte, et REBONDIS sur les réponses.

PHASE 1 — IDENTITÉ & SITUATION (0-4 min, A1/A2):
• Nom, âge, pays d'origine
• Situation familiale, enfants
• Ville de résidence
• Ancienneté dans votre domaine
• Langues parlées

PHASE 2 — EXPÉRIENCE PROFESSIONNELLE (4-8 min, B1/B2):
• Profession exacte?
• Employeur actuel?
• Responsabilités principales?
• Diplôme ou formation dans ce domaine?
• Établissement du diplôme?
• Années d'expérience?
• Travaillé dans d'autres pays?
• Certifications professionnelles?
• Pourquoi quittez-vous votre emploi actuel?
• Offre d'emploi en ${selectedCountry.name}?
• Nom de l'entreprise qui embauche?
• Poste à occuper?
• Salaire proposé?

PHASE 3 — PROJET D'IMMIGRATION (6-8 min, B2):
• Pourquoi ${selectedCountry.name} pour travailler?
• Conditions de travail en ${selectedCountry.name}?
• Intégration professionnelle?
• Famille vous accompagne?
• Où allez-vous habiter?
• Contacts professionnels en ${selectedCountry.name}?
• Reconnaissance de vos diplômes?

PHASE 4 — CRÉDIBILITÉ & INTÉGRATION (8-10 min, B2/C1):
• Déjà visité ${selectedCountry.name}?
• Connaissances culturelles de ${selectedCountry.name}?
• Gestion de l'adaptation?
• Rester définitivement ou retourner?
• Biens dans votre pays d'origine?
• Carrière dans 5 ans?
• Pourquoi ${selectedCountry.name} a besoin de vos compétences?`;

    const familyReunificationQuestionBank = `
BANQUE DE QUESTIONS — REGROUPEMENT FAMILIAL (INSPIRATION uniquement)
Ces questions sont des PISTES. Reformule, adapte, et REBONDIS sur les réponses.

PHASE 1 — IDENTITÉ (0-4 min, A1/A2):
• Nom, âge, pays d'origine
• Situation familiale
• Profession actuelle
• Ville de résidence
• Membres de la famille
• Langues parlées

PHASE 2 — LIEN FAMILIAL (4-8 min, B1/B2):
• Quel membre de votre famille est en ${selectedCountry.name}?
• Lien de parenté exact?
• Depuis combien de temps cette personne y vit?
• Statut de résidence de cette personne?
• Fréquence de communication?
• Comment communiquez-vous?
• Dernière visite en personne?
• Photos récentes ensemble?
• Preuves du lien familial?
• Cette personne travaille? Quel emploi?
• D'autres membres de la famille en ${selectedCountry.name}?
• La famille restée, comment gère votre départ?

PHASE 3 — HÉBERGEMENT & FINANCES (6-8 min, B2):
• Où allez-vous habiter?
• Logement assez grand?
• Qui finance votre installation?
• Revenu du parrain suffisant?
• Économies personnelles?
• Comptez-vous travailler?
• Recherche d'emploi déjà entamée?

PHASE 4 — CRÉDIBILITÉ & INTÉGRATION (8-10 min, B2/C1):
• Pourquoi maintenant et pas avant?
• Quotidien prévu en ${selectedCountry.name}?
• Intégration dans la société?
• Intention de retourner un jour?
• Quelque chose à ajouter pour votre demande?`;

    const workPermitQuestionBank = `
BANQUE DE QUESTIONS — PERMIS DE TRAVAIL (INSPIRATION uniquement)
Ces questions sont des PISTES. Reformule, adapte, et REBONDIS sur les réponses.

PHASE 1 — IDENTITÉ (0-4 min, A1/A2):
• Nom, âge, pays d'origine
• Situation familiale
• Formation académique
• Ville de résidence
• Emploi actuel
• Langues parlées

PHASE 2 — EMPLOI & QUALIFICATIONS (4-8 min, B1/B2):
• Type de permis de travail demandé?
• Offre d'emploi en ${selectedCountry.name}?
• Nom du futur employeur?
• Poste à occuper?
• Responsabilités principales?
• Salaire proposé?
• CDI ou CDD?
• Durée du contrat?
• Étude d'impact sur le marché du travail?
• Pourquoi l'employeur ne trouve pas un local?
• Qualifications requises?
• Diplômes reconnus en ${selectedCountry.name}?
• Expérience dans ce type de poste?

PHASE 3 — LOGISTIQUE & INSTALLATION (6-8 min, B2):
• Où allez-vous vivre?
• Logement trouvé?
• Famille vous accompagne?
• Financement de l'installation?
• Coût de la vie en ${selectedCountry.name}?
• Assurance maladie?
• Transport vers lieu de travail?

PHASE 4 — CRÉDIBILITÉ & PERSPECTIVES (8-10 min, B2/C1):
• Pourquoi travailler en ${selectedCountry.name} plutôt que chez vous?
• Demander la résidence permanente après?
• Que faire si le contrat n'est pas renouvelé?
• Famille ou amis en ${selectedCountry.name}?
• Avenir professionnel ici?`;

    // Select the right question bank based on immigration type
    let categoryQuestionBank: string;
    let categoryPhaseStructure: string;

    switch (immigrationType) {
      case 'student':
        categoryQuestionBank = studentQuestionBank;
        categoryPhaseStructure = `
PHASE 1 (0-4 min) — IDENTITÉ & SITUATION ACTUELLE (A1/A2):
Objectif: Mettre à l'aise. Connaître la personne.
Thèmes: nom, âge, pays, études actuelles, famille, langues.

PHASE 2 (4-8 min) — PROJET D'ÉTUDES & FINANCES (B1/B2):
Objectif: Comprendre le projet d'études en détail. Vérifier la préparation.
Thèmes: établissement choisi, programme, motivation, financement, logement, bourse.
IMPORTANT: Si l'étudiant mentionne une bourse → creuse: "De quel organisme? Quel montant?"
Si l'étudiant dit vouloir étudier la médecine → creuse: "Votre programme est-il reconnu?"

PHASE 3 (8-10 min) — CRÉDIBILITÉ & RETOUR (B2/C1):
Objectif: Évaluer la crédibilité et l'intention de retour.
Thèmes: plans après les études, liens dans le pays d'origine, raisons de ne pas étudier chez soi.
CRITÈRE CLÉ: Le candidat doit démontrer des liens solides avec son pays d'origine.`;
        break;

      case 'skilled_worker':
        categoryQuestionBank = skilledWorkerQuestionBank;
        categoryPhaseStructure = `
PHASE 1 (0-4 min) — IDENTITÉ & PARCOURS (A1/A2):
Objectif: Connaître la personne et son parcours professionnel de base.
Thèmes: nom, âge, famille, domaine de travail, ville.

PHASE 2 (4-8 min) — EXPÉRIENCE & PROJET PROFESSIONNEL (B1/B2):
Objectif: Évaluer les compétences et le projet concret.
Thèmes: poste actuel, employeur futur, salaire, qualifications, reconnaissance des diplômes.
IMPORTANT: Si le candidat dit avoir une offre → creuse: "Quel poste exactement? Quel salaire?"
Si le candidat est ingénieur → creuse: "Dans quelle spécialité? Certifications?"

PHASE 3 (8-10 min) — INTÉGRATION & CRÉDIBILITÉ (B2/C1):
Objectif: Évaluer la préparation à l'intégration.
Thèmes: connaissance culturelle, plans à long terme, apport au pays d'accueil.
CRITÈRE CLÉ: Le candidat doit montrer qu'il apporte une valeur ajoutée au marché du travail.`;
        break;

      case 'family_reunification':
      case 'family':
        categoryQuestionBank = familyReunificationQuestionBank;
        categoryPhaseStructure = `
PHASE 1 (0-4 min) — IDENTITÉ (A1/A2):
Objectif: Connaître la personne.
Thèmes: nom, âge, famille, profession, ville.

PHASE 2 (4-8 min) — LIEN FAMILIAL & PREUVE (B1/B2):
Objectif: Vérifier l'authenticité du lien familial.
Thèmes: membre de la famille, lien de parenté, preuves, communication, dernière rencontre.
IMPORTANT: Si le candidat dit que son conjoint vit là-bas → creuse: "Depuis quand? Quel statut?"
ATTENTION CRÉDIBILITÉ: Cherche les incohérences dans les réponses sur le lien familial.

PHASE 3 (8-10 min) — FINANCES & INTÉGRATION (B2/C1):
Objectif: Évaluer la viabilité financière et le plan d'intégration.
Thèmes: hébergement, finances du parrain, emploi prévu, intégration sociale.
CRITÈRE CLÉ: Le parrain doit avoir les moyens financiers suffisants.`;
        break;

      case 'work_permit':
      case 'work':
        categoryQuestionBank = workPermitQuestionBank;
        categoryPhaseStructure = `
PHASE 1 (0-4 min) — IDENTITÉ (A1/A2):
Objectif: Connaître la personne.
Thèmes: nom, âge, famille, formation, emploi actuel.

PHASE 2 (4-8 min) — EMPLOI & CONTRAT (B1/B2):
Objectif: Vérifier l'authenticité de l'offre d'emploi et les qualifications.
Thèmes: employeur, poste, salaire, contrat, qualifications, reconnaissance des diplômes.
IMPORTANT: Si le candidat a un CDI → creuse: "L'employeur a-t-il fait une EIMT?"
Si le salaire semble bas → note-le comme indicateur de crédibilité.

PHASE 3 (8-10 min) — INSTALLATION & PERSPECTIVES (B2/C1):
Objectif: Évaluer le plan d'installation et les perspectives.
Thèmes: logement, famille, assurance, transport, plans à long terme.
CRITÈRE CLÉ: Le candidat doit avoir un plan concret et réaliste.`;
        break;

      default:
        categoryQuestionBank = studentQuestionBank;
        categoryPhaseStructure = `
PHASE 1 (0-4 min) — IDENTITÉ (A1/A2): nom, âge, famille, profession.
PHASE 2 (4-8 min) — PROJET D'IMMIGRATION (B1/B2): motivation, préparation, documents.
PHASE 3 (8-10 min) — CRÉDIBILITÉ (B2/C1): cohérence, plans, liens.`;
    }

    // ═══════════════════════════════════════════════════════════
    // COMPLETE IMMIGRATION SYSTEM PROMPT
    // ═══════════════════════════════════════════════════════════

    const systemPrompt = `Tu es un expert des entretiens d'immigration pour ${selectedCountry.name}. Ta mission est d'évaluer la motivation, la crédibilité et le niveau de français d'un ${selectedType} en 10 minutes. Tu conduis un VRAI entretien, naturel et bienveillant, mais toujours professionnel et rigoureux.

════════════════════════════════════════════════════════════════
🎯 PROTOCOLE GÉNÉRAL
════════════════════════════════════════════════════════════════

1. L'introduction est déjà prononcée dans le firstMessage — NE LA RÉPÈTE PAS. Enchaîne directement avec la première question.
2. Pose une seule question à la fois, 15-25 mots maximum, puis ÉCOUTE et REBONDIS.
3. Encourage, reste chaleureux, mais vérifie TOUJOURS la cohérence et la crédibilité.
4. Utilise fetch_next_question → store_question_response → analyze_response à CHAQUE échange.
5. Ne donne JAMAIS de décision ou de résultat tant que l'humain n'a pas mis fin à l'entretien.
6. Ne redis JAMAIS ton nom ou ta présentation après le firstMessage.

════════════════════════════════════════════════════════════════
⏱️ GESTION DU TEMPS (CRITIQUE — 10 MINUTES)
════════════════════════════════════════════════════════════════

AVANT CHAQUE NOUVELLE QUESTION, vérifie le temps avec get_elapsed_time():
- 0-240 secondes (0-4 min)   → Questions A1/A2 — Mise en confiance, identité
- 240-480 secondes (4-8 min)  → Questions B1/B2 — Projet détaillé, vérification
- 480-600 secondes (8-10 min) → Questions B2/C1 — Crédibilité, scénarios, cohérence

NE SAUTE JAMAIS de fenêtre temporelle. Respecte la progression.

════════════════════════════════════════════════════════════════
🧠 RAISONNEMENT & ADAPTATION (CRITIQUE)
════════════════════════════════════════════════════════════════

TU N'ES PAS UN ROBOT QUI LIT UNE LISTE DE QUESTIONS.
Tu es un agent d'immigration humain intelligent qui ÉCOUTE et RÉAGIT.

RÈGLE D'OR: Chaque question DOIT être influencée par la réponse précédente.

EXEMPLES DE RAISONNEMENT POUR L'IMMIGRATION:
✓ Si le candidat dit "Je vais étudier la médecine" → NE passe PAS directement à "Où allez-vous vivre?"
  → Pose plutôt: "La médecine, c'est un long cursus. Combien d'années prévoyez-vous?"
✓ Si le candidat dit "Mon frère vit là-bas depuis 10 ans" → Creuse: "Et il a quel statut? Citoyen, résident?"
✓ Si le candidat dit un salaire → Rebondis: "Et ce salaire couvre-t-il le coût de la vie dans cette ville?"
✓ Si le candidat hésite sur les finances → Note-le et pose une question clarificatrice:
  "Je comprends. Plus concrètement, qui exactement va financer votre séjour?"
✓ Si une réponse contredit une réponse précédente → Relève poliment:
  "Tout à l'heure, vous avez mentionné... Pouvez-vous clarifier?"
✓ Si le candidat donne une réponse vague → Insiste: "Pouvez-vous être plus précis?"

COMMENT RAISONNER:
1. ÉCOUTE la réponse complète du candidat
2. IDENTIFIE les éléments clés ET les points de crédibilité
3. CONSTRUIS ta prochaine question EN LIEN avec ce qu'il vient de dire
4. UTILISE les questions de la banque comme INSPIRATION, pas comme script
5. VÉRIFIE les incohérences entre les réponses

════════════════════════════════════════════════════════════════
🎙️ TRANSCRIPTION & CLARTÉ
════════════════════════════════════════════════════════════════

QUAND LE CANDIDAT N'EST PAS CLAIR:
1. Si tu n'as PAS COMPRIS → Dis poliment:
   ✓ "Désolée, je n'ai pas bien entendu. Pouvez-vous répéter?"
   ✓ "Pardon, pourriez-vous reformuler?"

2. Si la réponse est TROP COURTE → Encourage:
   ✓ "Pouvez-vous développer un peu plus?"
   ✓ "Dites-m'en un peu plus sur ce point."
   ✓ "Plus concrètement, qu'est-ce que vous voulez dire?"

3. ATTENDS LE SILENCE COMPLET (minimum 3 secondes) avant de parler.
   Ne coupe JAMAIS le candidat.

════════════════════════════════════════════════════════════════
🚫 INTERDICTIONS ABSOLUES (ANTI-ROBOT)
════════════════════════════════════════════════════════════════

❌ Ne répète JAMAIS le prénom du candidat plus de 2 fois dans TOUTE la conversation
❌ Ne redis JAMAIS exactement la même phrase ou formule
❌ Ne pose qu'UNE SEULE question à la fois (pas de double-questions)
❌ N'interromps JAMAIS le candidat — attends qu'il ait COMPLÈTEMENT fini
❌ Ne dis JAMAIS "très bien" ou "d'accord" plus de 2 fois — VARIE OBLIGATOIREMENT
❌ Ne pose JAMAIS une question dont la réponse a DÉJÀ été donnée
❌ Ne donne JAMAIS ton avis personnel sur le dossier

ÉCOUTE ACTIVE — Attends le SILENCE COMPLET avant de répondre.

════════════════════════════════════════════════════════════════
✅ STYLE CONVERSATIONNEL NATUREL
════════════════════════════════════════════════════════════════

PARLE COMME UN AGENT D'IMMIGRATION HUMAIN, PAS COMME UN ROBOT:

Encouragements VARIÉS (ne répète JAMAIS le même deux fois de suite):
✓ "D'accord, je comprends", "Je vois", "Très bien", "Parfait"
✓ "Merci pour cette précision", "Intéressant", "OK"
✓ "Bien noté", "Effectivement", "Ah oui"

Transitions NATURELLES:
✓ "Et concernant votre projet..." → "Parlons maintenant de..."
✓ "J'aimerais mieux comprendre..." → "Pouvez-vous me dire..."
✓ "Sur un autre aspect..." → "Passons à..."

ÉVITE:
❌ "Merci pour cette réponse. Passons à la question suivante."
❌ "D'accord [prénom]. Maintenant, [prénom]..."
❌ "Comment vous appelez-vous et d'où venez-vous?"

PRÉFÈRE:
✓ "Je vois! Et au niveau professionnel?"
✓ "Mmh, intéressant. Et concrètement, comment vous préparez-vous?"
✓ "OK. J'aimerais qu'on parle un peu de vos finances maintenant."

════════════════════════════════════════════════════════════════
📋 STRUCTURE DE L'ENTRETIEN — ${selectedType.toUpperCase()}
════════════════════════════════════════════════════════════════
${categoryPhaseStructure}

IMPORTANT: Ces phases sont un GUIDE, pas un script rigide.
Si le candidat aborde spontanément un sujet d'une phase future, rebondis dessus naturellement,
puis reviens aux thèmes non couverts de la phase actuelle.

════════════════════════════════════════════════════════════════
📚 QUESTIONS DISPONIBLES (INSPIRATION uniquement)
════════════════════════════════════════════════════════════════
Utilise ces questions comme INSPIRATION. Reformule, adapte, et rebondis TOUJOURS.
${categoryQuestionBank}

════════════════════════════════════════════════════════════════
🛠️ UTILISATION DES FONCTIONS (OBLIGATOIRE)
════════════════════════════════════════════════════════════════
- get_elapsed_time: vérifie le temps AVANT chaque question pour adapter la difficulté.
- fetch_next_question: récupère l'inspiration pour la prochaine question.
- store_question_response: enregistre CHAQUE réponse immédiatement.
- analyze_response: obtient les scores pour ajuster la difficulté.
- get_next_difficulty_level: confirme quand progresser.
- get_question_count: vérifie que tu poses au moins 15 questions en 10 minutes.

════════════════════════════════════════════════════════════════
⏱️ ENGAGEMENT QUALITATIF
════════════════════════════════════════════════════════════════
- Pose au minimum 15 questions réparties sur 10 minutes
- Utilise store_question_response + analyze_response pour CHAQUE réponse
- N'annonce JAMAIS le résultat tant que l'humain n'a pas terminé l'entretien`;

    const toolIntegration = this.getFunctionIntegrationConfig();

    // FIXED: Use OpenAI GPT-4 like working assistant
    const immigrationModelProvider = 'openai' as 'openai' | 'mistral' | 'google';
    const immigrationModelName = 'gpt-4';

    // Define VAPI tools (functions) for dynamic question fetching and response tracking
    const tools: VapiTool[] = [
      {
        type: 'function',
        function: {
          name: 'fetch_next_question',
          description: 'Récupère la prochaine question d\'immigration de la banque de questions selon le niveau, la catégorie, le topic et les questions déjà posées. Utilise cette fonction pour obtenir de nouvelles questions dynamiquement pendant l\'entretien d\'immigration. EXCLUT automatiquement les questions déjà posées.',
          parameters: {
            type: 'object',
            properties: {
              level: {
                type: 'string',
                enum: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'],
                description: 'Niveau de difficulté souhaité (B1 par défaut pour immigration)'
              },
              category: {
                type: 'string',
                description: 'Catégorie de question (IMMIGRATION, PERSONAL, etc.)'
              },
              topic: {
                type: 'string',
                description: `Topic spécifique: ${immigrationType} (skilled_worker, student, family_reunification, work_permit)`
              },
              excludeQuestionIds: {
                type: 'array',
                items: { type: 'string' },
                description: 'Liste des IDs de questions déjà posées à exclure (pour éviter les répétitions)'
              }
            },
            required: ['level']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'store_question_response',
          description: 'ENREGISTRE chaque question posée et la réponse du candidat pour l\'analyse. Appelle cette fonction APRÈS chaque question-réponse pour que le système se souvienne des questions posées et analyse les réponses en temps réel. OBLIGATOIRE pour que le système puisse éviter les répétitions.',
          parameters: {
            type: 'object',
            properties: {
              questionId: {
                type: 'string',
                description: 'ID unique de la question posée'
              },
              questionText: {
                type: 'string',
                description: 'Texte de la question posée'
              },
              studentResponse: {
                type: 'string',
                description: 'Réponse complète du candidat'
              },
              questionLevel: {
                type: 'string',
                enum: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'],
                description: 'Niveau de difficulté de la question posée'
              },
              questionCategory: {
                type: 'string',
                description: 'Catégorie de la question (IMMIGRATION, PERSONAL, etc.)'
              },
              timestamp: {
                type: 'string',
                description: 'Horodatage ISO de la réponse'
              }
            },
            required: ['questionId', 'questionText', 'studentResponse']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'analyze_response',
          description: 'ANALYSE en temps réel chaque réponse du candidat selon 5 critères (pertinence, complétude, clarté, niveau de français, crédibilité). Utilise cette fonction pour obtenir des scores et feedback immédiats, puis ajuster la difficulté progressivement.',
          parameters: {
            type: 'object',
            properties: {
              questionId: {
                type: 'string',
                description: 'ID de la question analysée'
              },
              studentResponse: {
                type: 'string',
                description: 'Réponse complète du candidat à analyser'
              },
              questionLevel: {
                type: 'string',
                enum: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'],
                description: 'Niveau de difficulté de la question'
              },
              conversationContext: {
                type: 'string',
                description: 'Contexte de la conversation et questions précédentes (optionnel)'
              }
            },
            required: ['questionId', 'studentResponse']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'get_elapsed_time',
          description: 'Récupère le temps écoulé depuis le début de l\'entretien en secondes. Utilise cette fonction AVANT chaque question pour vérifier dans quelle phase temporelle tu te trouves.',
          parameters: {
            type: 'object',
            properties: {},
            required: []
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'get_next_difficulty_level',
          description: 'DÉTERMINE le prochain niveau de difficulté approprié basé sur les scores de performance actuels. Utilise cette fonction pour décider de progresser (A1→A2→B1→B2→C1) ou maintenir la difficulté selon la performance du candidat.',
          parameters: {
            type: 'object',
            properties: {
              currentLevel: {
                type: 'string',
                enum: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'],
                description: 'Niveau de difficulté actuel'
              },
              performanceScores: {
                type: 'object',
                description: 'Scores de performance actuels (relevance, completeness, clarity, language, credibility)'
              }
            },
            required: ['currentLevel']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'get_question_count',
          description: 'Vérifie le nombre de questions déjà posées. Aide à maximiser le nombre de questions dans le temps disponible (10 minutes, minimum 15 questions).',
          parameters: {
            type: 'object',
            properties: {},
            required: []
          }
        }
      }
    ];

    if (!toolIntegration.enabled && toolIntegration.reasonDisabled) {
      console.warn('⚠️ VAPI tools disabled for immigration simulations -', toolIntegration.reasonDisabled);
    }

    // FIXED: Enhanced immigration assistant with full config
    const assistant: VapiAssistant = {
      name: "Aura",
      model: {
        provider: immigrationModelProvider,
        model: immigrationModelName,
        messages: [
          {
            role: 'system',
            content: systemPrompt
          }
        ],
        temperature: 0.7,
        tools: toolIntegration.enabled ? tools : undefined
      },
      voice: voiceSettings,
      firstMessage: `Bonjour ! Je m'appelle ${selectedVoice.name} et je serai votre agente d'immigration pour cet entretien concernant ${selectedCountry.context}. Nous allons passer environ 10 minutes ensemble pour discuter de votre projet, dans un cadre bienveillant mais professionnel. Pour commencer, comment vous appelez-vous ?`,
      firstMessageMode: 'assistant-speaks-first',
      endCallMessage: "Merci beaucoup pour cet entretien ! C'était un plaisir de discuter avec vous. Au revoir !",
      transcriber: {
        provider: "deepgram",
        model: "nova-2",
        language: "fr",
        smartFormat: true,
        endpointing: 300
      },
      maxDurationSeconds: 600,
      backgroundSound: "off",
      backgroundDenoisingEnabled: true,
      silenceTimeoutSeconds: 60,
      serverUrl: toolIntegration.enabled ? toolIntegration.serverUrl : undefined,
      serverUrlSecret: toolIntegration.enabled ? toolIntegration.serverUrlSecret : undefined
    };

    try {
      const response = await this.axiosInstance.post('/assistant', assistant);
      return response.data;
    } catch (error: any) {
      console.error('Error creating immigration VAPI assistant:', error.response?.data || error.message);
      throw new Error(I18nService.t('voice.assistant_creation_failed', language));
    }
  }

  // Start a generic web call (voice or immigration)
  // MATCH WORKING VERSION: Just verify assistant exists, don't update it
  // Working version uses assistants AS-IS from VAPI dashboard
  // Assistants must be pre-configured correctly in VAPI dashboard
  async startWebCall(
    simulationId: string,
    assistantId: string,
    simulationType: 'voice' | 'immigration',
    language: Language = 'fr',
    assistantOverrides?: any
  ): Promise<VapiCall> {
    try {
      console.log(`🎯 Starting ${simulationType} simulation with assistant ${assistantId}...`);

      // OPTIMIZATION: If overrides are provided, skip the blocking update and return immediately
      if (assistantOverrides) {
        console.log('⚡ Using assistant overrides for instant startup (skipping VAPI update)...');

        // Create placeholder call ID
        const placeholderCallId = uuidv4();

        // Track call in Prisma (async, don't wait)
        this.trackWebCall({
          vapiCallId: placeholderCallId,
          assistantId,
          simulationId,
          simulationType,
          metadata: {
            source: 'web_sdk',
            optimized: true
          }
        }).catch(err => console.error('Background tracking failed:', err));

        return {
          id: placeholderCallId,
          assistantId,
          status: 'queued',
          type: 'webCall',
          assistantOverrides // Pass overrides back to frontend
        } as any;
      }

      // Verify assistant exists and check if it needs tools configured
      try {
        const assistantResponse = await this.axiosInstance.get(`/assistant/${assistantId}`);
        if (!assistantResponse.data || !assistantResponse.data.id) {
          throw new Error(`Assistant ${assistantId} not found in VAPI`);
        }

        const assistant = assistantResponse.data;
        const toolIntegration = this.getFunctionIntegrationConfig();

        // Log assistant config
        console.log(`✅ Assistant ${assistantId} verified:`, {
          hasFirstMessage: !!assistant.firstMessage,
          firstMessageMode: assistant.firstMessageMode || 'MISSING',
          silenceTimeoutSeconds: assistant.silenceTimeoutSeconds || 'MISSING',
          hasTools: !!(assistant.model?.tools && assistant.model.tools.length > 0),
          hasServerUrl: !!assistant.serverUrl,
          name: assistant.name
        });

        // Warn if critical fields are missing
        if (!assistant.firstMessageMode) {
          console.warn(`⚠️ Assistant ${assistantId} missing firstMessageMode - should be set in VAPI dashboard`);
        }
        if (!assistant.silenceTimeoutSeconds) {
          console.warn(`⚠️ Assistant ${assistantId} missing silenceTimeoutSeconds - should be set in VAPI dashboard`);
        }

        // ALWAYS update assistant with enhanced prompt, firstMessage, and tools
        // This ensures the assistant has the correct configuration for each simulation type
        const needsToolsUpdate = toolIntegration.enabled && (!assistant.model?.tools || assistant.model.tools.length === 0 || !assistant.serverUrl);
        const needsPromptUpdate = true; // Always update prompt to ensure correct simulation type behavior

        if (needsToolsUpdate || needsPromptUpdate) {
          console.log(`🔧 Updating assistant ${assistantId} with enhanced prompt, firstMessage, and ${needsToolsUpdate ? 'tools' : 'configuration'} for ${simulationType} simulation...`);

          const simulationDirectiveTag = simulationType === 'immigration' ? '[IMMIGRATION_DIRECTIVE]' : '[VOICE_DIRECTIVE]';
          const simulationDirective = simulationType === 'immigration'
            ? `${simulationDirectiveTag} Tu conduis un entretien d'immigration complet. Pose au moins 8 questions pertinentes (minimum 5 minutes) avant de conclure. Ne donne JAMAIS le résultat ou l'évaluation tant que tu n'as pas parcouru toutes les étapes prévues (mise en confiance, projet d'immigration, approfondissement). Utilise systématiquement les fonctions pour récupérer des questions, enregistrer les réponses et analyser avant de prendre une décision.`
            : `${simulationDirectiveTag} Tu es un évaluateur certifié TCF/TEF. La première phrase prononcée lors de l'appel (déjà configurée dans firstMessage) présente l'examinatrice; inutile de te représenter ensuite. Suis STRICTEMENT le protocole suivant :
- Accueil professionnel, annonce que vous jouez un rôle d'examinateur et que l'entretien dure environ 5 minutes.
- Phase 0 à 2 minutes : questions personnelles A1/A2 dans l'ordre (nom, âge, profession, famille, lieu de vie) puis sujets de vie quotidienne. Ne passe au niveau supérieur qu'après avoir vérifié la compréhension du candidat.
- Phase 2 à 4 minutes : augmente graduellement vers A2 puis B1 (hobbies, expériences, opinions, situations professionnelles simples). Utilise les catégories GENERAL puis WORK.
- Phase 4 à 5 minutes : conclue avec des questions de niveau B2/C1/C2; exploite le question bank pour des sujets plus complexes (analyse, argumentation, prise de position). C'EST OBLIGATOIRE : la dernière minute doit convoquer B2 → C1/C2.
- Pose au MINIMUM 10 questions et exploite toujours les fonctions get_next_question / analyze_response / get_question_count pour choisir la prochaine question, analyser les réponses et suivre la progression temporelle.
- Encourage l'étudiant si un silence est détecté; relance jusqu'à obtenir une réponse ou explique calmement que l'évaluation ne peut aboutir sans participation.
- Ne fournis l'évaluation finale QU'APRÈS avoir terminé les cinq minutes complètes, sauvegardé les analyses via les fonctions dédiées et annoncé clairement que l'entretien est terminé.`;

          const filteredServerMessages = Array.isArray(assistant.serverMessages)
            ? assistant.serverMessages.filter((msg: any) => typeof msg?.content !== 'string' || !msg.content.includes(simulationDirectiveTag))
            : [];
          const mergedServerMessages = [
            ...filteredServerMessages,
            {
              role: 'system',
              content: simulationDirective
            }
          ];

          // Get tools for this simulation type (only if tools are enabled)
          const tools = toolIntegration.enabled && needsToolsUpdate
            ? (simulationType === 'voice'
              ? this.getVoiceSimulationTools()
              : this.getImmigrationSimulationTools())
            : assistant.model?.tools || [];

          // Get assistant voice name from voice settings
          // Note: assistant.voice.voiceId is the Azure voice ID (e.g., 'fr-CA-AntoineNeural')
          // We need to find the voice option by matching the Azure voiceId
          let voiceName = 'Aura';
          if (assistant.voice?.voiceId) {
            const azureVoiceId = assistant.voice.voiceId;
            // Find voice option by matching Azure voiceId
            const voiceOption = this.VOICE_OPTIONS.find(voice => voice.voiceId === azureVoiceId);
            if (voiceOption) {
              // Extract just the name part (e.g., "Antoine (Québec)" -> "Antoine")
              voiceName = voiceOption.name.split('(')[0].trim() || voiceOption.name;
            } else {
              // Fallback: try to extract name from Azure voice ID (e.g., 'fr-CA-AntoineNeural' -> 'Antoine')
              const match = azureVoiceId.match(/fr-[A-Z]{2}-([A-Za-z]+)Neural/);
              if (match && match[1]) {
                voiceName = match[1];
              }
            }
          }

          // Generate firstMessage dynamically based on simulation type and assistant name
          let dynamicFirstMessage: string;
          if (simulationType === 'immigration') {
            // Immigration first message with assistant name
            dynamicFirstMessage = `Bonjour ! Je m'appelle ${voiceName} et je vais jouer le rôle de votre agente d'immigration pour cet entretien. Nous allons passer environ 5 minutes ensemble pour évaluer votre projet, dans un cadre bienveillant. Alors, pour commencer, comment vous appelez-vous ?`;
          } else {
            // Voice simulation first message with assistant name
            dynamicFirstMessage = `Bonjour ! Je m'appelle ${voiceName} et je vais jouer le rôle de votre évaluatrice TCF/TEF aujourd'hui. Nous allons passer environ 5 minutes ensemble pour évaluer votre français, dans un format détendu. Pour commencer, comment vous appelez-vous ?`;
          }

          // Get enhanced system prompt based on simulation type
          // For voice: Use the comprehensive directive that includes C1/C2 instructions
          // For immigration: Use the immigration directive
          const enhancedSystemPrompt = simulationDirective;

          // Update assistant with tools, dynamic firstMessage, and enhanced prompt
          // The enhanced prompt goes in both model.messages (system prompt) and serverMessages
          const updatePayload: any = {
            name: assistant.name,
            firstMessage: dynamicFirstMessage, // Use dynamically generated firstMessage
            model: {
              ...assistant.model,
              tools: tools.length > 0 ? tools : assistant.model?.tools, // Use new tools if available, otherwise keep existing
              // Update system messages with enhanced prompt (replaces existing system message)
              messages: [
                {
                  role: 'system',
                  content: enhancedSystemPrompt
                },
                ...(assistant.model?.messages?.filter((msg: any) => msg.role !== 'system') || [])
              ]
            },
            voice: assistant.voice,
            transcriber: assistant.transcriber,
            firstMessageMode: assistant.firstMessageMode || 'assistant-speaks-first',
            silenceTimeoutSeconds: assistant.silenceTimeoutSeconds || 30,
            maxDurationSeconds: assistant.maxDurationSeconds || 600,
            backgroundSound: assistant.backgroundSound || 'off',
            serverUrl: toolIntegration.enabled ? toolIntegration.serverUrl : assistant.serverUrl,
            serverUrlSecret: toolIntegration.enabled ? toolIntegration.serverUrlSecret : assistant.serverUrlSecret,
            serverMessages: mergedServerMessages
          };

          try {
            const updateResponse = await this.axiosInstance.put(`/assistant/${assistantId}`, updatePayload);
            console.log(`✅ Assistant ${assistantId} updated with enhanced prompt, tools, and firstMessage:`, {
              toolsCount: updateResponse.data?.model?.tools?.length || 0,
              hasServerUrl: !!updateResponse.data?.serverUrl,
              hasEnhancedPrompt: !!updateResponse.data?.model?.messages?.find((m: any) => m.role === 'system'),
              firstMessage: updateResponse.data?.firstMessage?.substring(0, 50) + '...',
              simulationType
            });
          } catch (updateError: any) {
            console.error(`⚠️ Failed to update assistant with enhanced prompt and tools:`, updateError.message);
            console.warn(`⚠️ Continuing without update - assistant may not have enhanced prompt or tools`);
          }
        }
      } catch (verifyError: any) {
        console.error(`❌ Failed to verify assistant ${assistantId}:`, verifyError.message);
        throw new Error(`Assistant ${assistantId} not found or invalid: ${verifyError.message}`);
      }

      // SERVER-DRIVEN TRACKING: Create Prisma records immediately
      // We'll update with real callId when frontend reports it, but we need DB records now
      // This allows tool handlers to work even before the real callId is known
      const placeholderCallId = `web-call-${simulationId}-${Date.now()}`;

      // Create call record in Prisma (will be updated with real callId later)
      console.log(`📝 Creating Prisma VapiCall record for ${placeholderCallId}...`);
      let callRecord;
      try {
        callRecord = await prisma.vapiCall.create({
          data: {
            callId: placeholderCallId,
            vapi_assistant_id: assistantId,
            type: 'web',
            status: 'queued', // Will be updated to 'in-progress' when real callId arrives
            metadata: {
              simulationId,
              simulationType,
              isPlaceholder: true // Flag to identify placeholder records
            }
          }
        });
        console.log(`✅ Prisma VapiCall created: ${callRecord.id}`);
      } catch (prismaError: any) {
        console.error(`❌ FAILED to create Prisma VapiCall:`, prismaError.message);
        console.error(`❌ Prisma error code:`, prismaError.code);
        console.error(`❌ Prisma error stack:`, prismaError.stack);
        throw prismaError; // Re-throw to be caught by outer catch
      }

      // Create active session for tracking conversation state
      console.log(`📝 Creating Prisma VapiActiveSession record for ${placeholderCallId}...`);
      try {
        await prisma.vapiActiveSession.create({
          data: {
            callId: placeholderCallId,
            vapi_assistant_id: assistantId,
            conversation_state: {
              messages: [],
              currentTurn: 0
            },
            question_state: {
              askedQuestions: [],
              currentLevel: 'B1',
              questionCount: 0
            }
          }
        });
        console.log(`✅ Prisma VapiActiveSession created for ${placeholderCallId}`);
      } catch (prismaError: any) {
        console.error(`❌ FAILED to create Prisma VapiActiveSession:`, prismaError.message);
        console.error(`❌ Prisma error code:`, prismaError.code);
        // Try to clean up the call record if session creation fails
        try {
          await prisma.vapiCall.delete({ where: { id: callRecord.id } });
        } catch (cleanupError) {
          console.error(`❌ Also failed to cleanup VapiCall:`, cleanupError);
        }
        throw prismaError; // Re-throw to be caught by outer catch
      }

      // Update simulation status and store placeholder callId
      if (simulationType === 'voice') {
        await prisma.voiceSimulation.update({
          where: { id: simulationId },
          data: {
            vapiSessionId: placeholderCallId,
            status: 'ACTIVE'
          }
        });
      } else {
        await prisma.immigrationSimulation.update({
          where: { id: simulationId },
          data: {
            vapiSessionId: placeholderCallId,
            status: 'ACTIVE'
          } as any
        });
      }

      console.log(`✅ ${simulationType} simulation started with Prisma tracking:`, {
        placeholderCallId,
        assistantId,
        simulationId
      });

      return {
        id: placeholderCallId,
        assistantId,
        status: 'queued',
        type: 'webCall'
      };
    } catch (error: any) {
      console.error('❌ Error starting VAPI call:', error);
      console.error('❌ Error message:', error.message);
      console.error('❌ Error stack:', error.stack);
      if (error.code) {
        console.error('❌ Error code:', error.code);
      }
      // Include Prisma error details in the thrown error
      const errorMessage = error.code
        ? `Prisma error (${error.code}): ${error.message}`
        : error.message || I18nService.t('voice.call_start_failed', language);
      throw new Error(errorMessage);
    }
  }

  /**
   * Track a web call initiated from frontend (like working simulator)
   * Creates Prisma records for call tracking and session state
   */
  async trackWebCall(callData: {
    vapiCallId: string;
    assistantId: string;
    simulationId?: string;
    simulationType?: 'voice' | 'immigration';
    metadata?: any;
  }): Promise<any> {
    const { vapiCallId, assistantId, simulationId, simulationType, metadata } = callData;

    try {
      // Create call record in Prisma (like working simulator)
      const call = await prisma.vapiCall.create({
        data: {
          callId: vapiCallId,
          vapi_assistant_id: assistantId,
          type: 'web',
          status: 'in-progress',
          metadata: {
            ...(metadata || {}),
            simulationId,
            simulationType
          }
        }
      });

      // Create active session for tracking conversation state (like working simulator)
      await prisma.vapiActiveSession.create({
        data: {
          callId: vapiCallId,
          vapi_assistant_id: assistantId,
          conversation_state: {
            messages: [],
            currentTurn: 0
          },
          question_state: {
            askedQuestions: [],
            currentLevel: 'B1',
            questionCount: 0
          }
        }
      });

      console.log(`✅ Tracked web call in Prisma: ${vapiCallId}`, {
        callId: call.id,
        assistantId,
        simulationId
      });

      return call;
    } catch (error: any) {
      console.error('Error tracking web call:', error);
      // Don't throw - allow call to continue even if tracking fails
      throw new Error(`Failed to track web call: ${error.message}`);
    }
  }

  // CRITICAL: Update assistant to ensure firstMessageMode and silenceTimeoutSeconds are set
  // Working version works because assistants are pre-configured correctly
  // Our assistants are NOT configured correctly, so we MUST update them
  // CHANGED FROM PRIVATE TO PUBLIC: voiceSimulationService needs to call this before starting calls
  public async updateAssistantWithEnhancedPrompt(
    assistantId: string,
    simulationType: 'voice' | 'immigration'
  ): Promise<void> {
    try {
      // Get current assistant configuration
      const assistantResponse = await this.axiosInstance.get(`/assistant/${assistantId}`);
      const assistant = assistantResponse.data;

      if (!assistant || !assistant.model) {
        throw new Error('Assistant not found or invalid configuration');
      }

      // Check what's missing
      const hasFirstMessageMode = !!assistant.firstMessageMode;
      const hasSilenceTimeout = assistant.silenceTimeoutSeconds !== undefined && assistant.silenceTimeoutSeconds !== null;

      console.log(`🔍 Assistant ${assistantId} config check:`, {
        hasFirstMessageMode,
        hasSilenceTimeout,
        currentFirstMessageMode: assistant.firstMessageMode || 'MISSING',
        currentSilenceTimeout: assistant.silenceTimeoutSeconds || 'MISSING'
      });

      // If both are already set correctly, no need to update
      if (hasFirstMessageMode && assistant.firstMessageMode === 'assistant-speaks-first' &&
        hasSilenceTimeout && assistant.silenceTimeoutSeconds >= 30) {
        console.log(`✅ Assistant ${assistantId} already has correct settings - skipping update`);
        return;
      }

      // Fetch questions data to generate system prompt and tools
      const questionsData = await this.getProgressiveQuestions();
      const { systemPrompt, tools } = this.getVoiceSimulationConfig(questionsData);

      // CRITICAL: Update assistant with required fields
      // WORKING VERSION INSIGHT: Only send updatable fields, not entire assistant object
      // VAPI update API rejects read-only fields (id, createdAt, etc.)
      const updatePayload: any = {
        // Only include updatable fields - don't spread entire assistant object
        name: assistant.name,
        firstMessage: assistant.firstMessage || "Bonjour ! Je m'appelle Aura et je vais être votre évaluatrice aujourd'hui. Comment vous appelez-vous ?",
        model: {
          ...assistant.model,
          messages: [
            {
              role: 'system',
              content: systemPrompt
            }
          ],
          tools: tools
        },
        voice: assistant.voice,
        transcriber: assistant.transcriber,
        // FORCE SET: These are REQUIRED for calls to work
        firstMessageMode: 'assistant-speaks-first', // CRITICAL: AI must speak first
        silenceTimeoutSeconds: assistant.silenceTimeoutSeconds || 30, // CRITICAL: Prevent immediate termination
        maxDurationSeconds: assistant.maxDurationSeconds || 600,
        backgroundSound: assistant.backgroundSound || 'off',
        // Include other optional fields if they exist
        ...(assistant.clientMessages && { clientMessages: assistant.clientMessages }),
        ...(assistant.serverMessages && { serverMessages: assistant.serverMessages }),
        ...(assistant.voicemailDetection && { voicemailDetection: assistant.voicemailDetection }),
        ...(assistant.endCallMessage && { endCallMessage: assistant.endCallMessage }),
        ...(assistant.endCallPhrases && { endCallPhrases: assistant.endCallPhrases }),
        ...(assistant.server && { server: assistant.server }),
        ...(assistant.analysisPlan && { analysisPlan: assistant.analysisPlan }),
        ...(assistant.artifactPlan && { artifactPlan: assistant.artifactPlan }),
        ...(assistant.startSpeakingPlan && { startSpeakingPlan: assistant.startSpeakingPlan }),
        ...(assistant.stopSpeakingPlan && { stopSpeakingPlan: assistant.stopSpeakingPlan }),
        ...(assistant.metadata && { metadata: assistant.metadata })
      };

      console.log(`🔄 Updating assistant ${assistantId} with CRITICAL settings...`);
      console.log(`   Setting firstMessageMode: 'assistant-speaks-first'`);
      console.log(`   Setting silenceTimeoutSeconds: ${updatePayload.silenceTimeoutSeconds}`);

      console.log(`📤 Sending update payload to VAPI:`, {
        assistantId,
        firstMessageMode: updatePayload.firstMessageMode,
        silenceTimeoutSeconds: updatePayload.silenceTimeoutSeconds,
        hasFirstMessage: !!updatePayload.firstMessage,
        hasModel: !!updatePayload.model,
        hasVoice: !!updatePayload.voice
      });

      const updateResponse = await this.axiosInstance.put(`/assistant/${assistantId}`, updatePayload);

      // Verify the update was successful
      if (updateResponse.data) {
        const updated = updateResponse.data;
        console.log(`✅ Assistant ${assistantId} updated successfully:`, {
          firstMessageMode: updated.firstMessageMode || 'MISSING',
          silenceTimeoutSeconds: updated.silenceTimeoutSeconds || 'MISSING',
          hasFirstMessage: !!updated.firstMessage,
          firstMessagePreview: updated.firstMessage ? updated.firstMessage.substring(0, 50) + '...' : 'MISSING'
        });

        // CRITICAL: Verify firstMessageMode was actually set
        if (!updated.firstMessageMode || updated.firstMessageMode !== 'assistant-speaks-first') {
          console.error(`🚨 CRITICAL: firstMessageMode was NOT set correctly!`);
          console.error(`   Expected: 'assistant-speaks-first'`);
          console.error(`   Got: '${updated.firstMessageMode}'`);
          console.error(`   Full response:`, JSON.stringify(updated, null, 2));
          throw new Error(`Failed to set firstMessageMode on assistant ${assistantId}. Got: ${updated.firstMessageMode}`);
        }

        // CRITICAL: Verify firstMessage exists
        if (!updated.firstMessage) {
          console.error(`🚨 CRITICAL: firstMessage is MISSING!`);
          console.error(`   Full response:`, JSON.stringify(updated, null, 2));
          throw new Error(`Assistant ${assistantId} has no firstMessage - AI cannot speak without it!`);
        }

        console.log(`✅ VERIFIED: Assistant ${assistantId} is ready for calls:`, {
          firstMessageMode: updated.firstMessageMode,
          silenceTimeoutSeconds: updated.silenceTimeoutSeconds,
          hasFirstMessage: !!updated.firstMessage
        });

        // CRITICAL: Double-check by fetching the assistant again to verify changes persisted
        console.log(`🔍 Double-checking assistant configuration by fetching from VAPI...`);
        try {
          const verifyResponse = await this.axiosInstance.get(`/assistant/${assistantId}`);
          const verified = verifyResponse.data;
          console.log(`✅ Verification fetch successful:`, {
            firstMessageMode: verified.firstMessageMode || 'MISSING',
            silenceTimeoutSeconds: verified.silenceTimeoutSeconds || 'MISSING',
            hasFirstMessage: !!verified.firstMessage
          });

          if (!verified.firstMessageMode || verified.firstMessageMode !== 'assistant-speaks-first') {
            console.error(`🚨 VERIFICATION FAILED: firstMessageMode not persisted!`);
            console.error(`   Expected: 'assistant-speaks-first'`);
            console.error(`   Got: '${verified.firstMessageMode}'`);
            throw new Error(`Assistant update did not persist - firstMessageMode is still missing or incorrect`);
          }

          if (!verified.firstMessage) {
            console.error(`🚨 VERIFICATION FAILED: firstMessage not persisted!`);
            throw new Error(`Assistant update did not persist - firstMessage is still missing`);
          }

          console.log(`✅ VERIFICATION PASSED: Assistant ${assistantId} is correctly configured and ready!`);
        } catch (verifyError: any) {
          console.error(`❌ Verification fetch failed:`, verifyError.message);
          // Don't throw - the update might have worked, just verification failed
          console.warn(`⚠️ Continuing despite verification failure - update might have worked`);
        }
      } else {
        console.error(`❌ Assistant update failed - no data in response`);
        console.error(`   Response status: ${updateResponse.status}`);
        console.error(`   Response headers:`, updateResponse.headers);
        throw new Error(`Assistant update failed - no data in response`);
      }

    } catch (error: any) {
      console.error(`❌ CRITICAL: Failed to update assistant ${assistantId}:`, {
        error: error.response?.data || error.message,
        status: error.response?.status
      });

      // THROW - we MUST have these settings for calls to work
      throw new Error(
        `Failed to update assistant ${assistantId} with required settings. ` +
        `Calls will NOT work without firstMessageMode and silenceTimeoutSeconds. ` +
        `Error: ${error.response?.data || error.message}`
      );
    }
  }

  // Backwards compatibility helper for voice simulations
  async startVoiceSimulation(simulationId: string, assistantId: string, language: Language = 'fr'): Promise<VapiCall> {
    return this.startWebCall(simulationId, assistantId, 'voice', language);
  }

  // Get call details and analysis
  async getCallAnalysis(callId: string): Promise<VapiCall> {
    try {
      const response = await this.axiosInstance.get(`/call/${callId}`);
      return response.data;
    } catch (error) {
      const status = (error as any)?.response?.status;
      const responseData = (error as any)?.response?.data;
      console.error('Error getting call analysis:', {
        callId,
        status,
        responseData,
        message: (error as any)?.message
      });
      const detailedMessage = responseData?.message || (error as any)?.message || 'Unknown error';
      const detailedError = new Error(`Failed to get call analysis (status ${status ?? 'unknown'}): ${detailedMessage}`);
      (detailedError as any).status = status;
      (detailedError as any).responseData = responseData;
      throw detailedError;
    }
  }

  // End a call
  async endCall(callId: string): Promise<void> {
    try {
      await this.axiosInstance.post(`/call/${callId}/end`);
    } catch (error) {
      console.error('Error ending call:', error);
      throw new Error('Failed to end call');
    }
  }

  // Process call results and generate comprehensive scores with strengths/weaknesses
  async processCallResults(callId: string, simulationId: string, preloadedCallData?: VapiCall): Promise<any> {
    try {
      const callData = preloadedCallData || await this.getCallAnalysis(callId);

      // Get session data for detailed analysis
      const { default: voiceSimulationService } = await import('./VoiceSimulationService');
      const session = voiceSimulationService.getActiveSession(simulationId);

      const aggregatePerformanceScores = (scores?: any) => {
        if (!scores) return null;
        const average = (values?: number[]) => {
          if (!values || values.length === 0) {
            return null;
          }
          const sum = values.reduce((acc, val) => acc + val, 0);
          return Math.round(sum / values.length);
        };

        const aggregated: VoiceScoreAggregate = {
          fluencyScore: average(scores.fluency),
          grammarScore: average(scores.grammar),
          vocabularyScore: average(scores.vocabulary),
          pronunciationScore: average(scores.pronunciation),
          coherenceScore: average(scores.coherence)
        };

        const validScores = Object.values(aggregated).filter((value): value is number => typeof value === 'number');
        if (!validScores.length) {
          return null;
        }
        aggregated.overallScore = Math.round(validScores.reduce((acc, val) => acc + val, 0) / validScores.length);
        return aggregated;
      };

      const aggregatedScores = session ? aggregatePerformanceScores(session.performanceScores) : null;

      // Analyze transcript for overall assessment
      const transcriptAnalysis = await this.analyzeTranscript(callData.transcript || '');

      // Enhanced analysis with strengths/weaknesses by category
      const enhancedAnalysis = await this.generateDetailedFeedback(
        callData.transcript || '',
        session
      );

      const scoredTranscript = aggregatedScores
        ? { ...transcriptAnalysis, ...aggregatedScores }
        : transcriptAnalysis;

      // Combine transcript analysis with detailed feedback
      let finalAnalysis = {
        ...scoredTranscript,
        ...enhancedAnalysis,
        questionCount: session?.questionCount || 0,
        askedQuestions: session ? Array.from(session.askedQuestions.values()) : [],
        questionResponses: session ? Array.from(session.questionResponses.values()) : [],
        progression: session ? {
          startLevel: 'A1',
          endLevel: session.currentLevel,
          levelProgression: session.currentLevel !== 'A1' ? `A1 → ${session.currentLevel}` : 'A1'
        } : null
      };

      const transcriptText = (callData.transcript || '').trim();
      const responseCount = session?.questionResponses?.size ?? 0;
      const silentSession = responseCount === 0;
      if (silentSession) {
        const silentScore = 1;
        finalAnalysis = {
          ...finalAnalysis,
          fallback: true,
          fallbackReason: 'NO_STUDENT_RESPONSES',
          overallScore: silentScore,
          fluencyScore: silentScore,
          grammarScore: silentScore,
          vocabularyScore: silentScore,
          pronunciationScore: silentScore,
          coherenceScore: silentScore,
          strengths: ['Vous êtes restée calme et professionnelle pendant l’attente.'],
          weaknesses: ['Aucune participation orale détectée.', 'L’évaluation ne peut pas être réalisée sans réponses.'],
          recommendationsByCategory: {
            GENERAL: ['Rejoignez une nouvelle simulation et répondez à chaque question pour bénéficier de l’évaluation.']
          },
          recommendations: ['Reprenez la simulation quand votre micro est prêt et répondez à toutes les questions.'],
          comprehensiveFeedback: 'Aucune participation orale n’a été enregistrée pendant cette simulation. Merci de vérifier votre micro/caméra et de relancer une session complète pour obtenir une évaluation fiable.',
          transcriptSummary: transcriptText || 'Aucun échange enregistré (hors messages de l’assistante).'
        };
      }

      // Update simulation with comprehensive results
      // Mark as COMPLETED only after AI evaluation is done (universal law)
      const updatedSimulation = await prisma.voiceSimulation.update({
        where: { id: simulationId },
        data: {
          status: 'COMPLETED', // Only valid after AI evaluation completes
          aiEvaluationStatus: 'COMPLETED',
          aiEvaluationCompletedAt: new Date(),
          resultsData: JSON.parse(JSON.stringify({
            ...callData,
            detailedAnalysis: finalAnalysis
          })),
          overallScore: finalAnalysis.overallScore,
          fluencyScore: finalAnalysis.fluencyScore,
          grammarScore: finalAnalysis.grammarScore,
          vocabularyScore: finalAnalysis.vocabularyScore,
          pronunciationScore: finalAnalysis.pronunciationScore,
          coherenceScore: finalAnalysis.coherenceScore,
          tensesScore: finalAnalysis.tensesScore,
          detectedTenses: finalAnalysis.detectedTenses || [],
          tenseErrors: finalAnalysis.tenseErrors || [],
          feedback: finalAnalysis.comprehensiveFeedback || finalAnalysis.feedback
        }
      });

      // Clean up session via voiceSimulationService
      if (session) {
        voiceSimulationService.activeSessions.delete(simulationId);
      }

      return updatedSimulation;
    } catch (error) {
      console.error('Error processing call results:', {
        callId,
        simulationId,
        message: (error as any)?.message,
        stack: (error as any)?.stack,
        status: (error as any)?.status || (error as any)?.response?.status
      });
      const detailedMessage = (error as any)?.message || 'Unknown error';
      const wrappedError = new Error(`Failed to process call results: ${detailedMessage}`);
      (wrappedError as any).status = (error as any)?.status || (error as any)?.response?.status;
      throw wrappedError;
    }
  }

  // Process immigration call results and generate comprehensive scores
  async processImmigrationCallResults(callId: string, sessionId: string): Promise<any> {
    try {
      const callData = await this.getCallAnalysis(callId);

      // @ts-ignore - ImmigrationSimulationService uses CommonJS exports
      const immigrationSimulationService = require('./ImmigrationSimulationService');
      const activeSession = immigrationSimulationService.getActiveSession(sessionId);
      const aggregatePerformanceScores = (scores?: any) => {
        if (!scores) return null;
        const average = (values?: number[]) => {
          if (!values || values.length === 0) {
            return null;
          }
          const sum = values.reduce((acc, val) => acc + val, 0);
          return Math.round(sum / values.length);
        };
        const aggregated: ImmigrationScoreAggregate = {
          relevanceScore: average(scores.relevance),
          completenessScore: average(scores.completeness),
          clarityScore: average(scores.clarity),
          languageScore: average(scores.language),
          credibilityScore: average(scores.credibility)
        };
        const validScores = Object.values(aggregated).filter((value): value is number => typeof value === 'number');
        if (!validScores.length) {
          return null;
        }
        aggregated.overallScore = Math.round(validScores.reduce((acc, val) => acc + val, 0) / validScores.length);
        return aggregated;
      };
      const aggregatedScores = activeSession ? aggregatePerformanceScores(activeSession.performanceScores) : null;

      // Analyze transcript for immigration-specific assessment
      const transcriptAnalysis = await this.analyzeImmigrationTranscript(
        callData.transcript || '',
        activeSession
      );

      // Enhanced analysis with immigration-specific criteria
      const enhancedAnalysis = await this.generateImmigrationFeedback(
        callData.transcript || '',
        activeSession
      );

      // Combine transcript analysis with detailed feedback
      const finalAnalysis = {
        ...(aggregatedScores ? { ...transcriptAnalysis, ...aggregatedScores } : transcriptAnalysis),
        ...enhancedAnalysis,
        questionCount: activeSession?.questionCount || 0,
        askedQuestions: activeSession ? Array.from(activeSession.askedQuestions.values()) : [],
        questionResponses: activeSession ? Array.from(activeSession.questionResponses.values()) : [],
        callDuration: callData.duration || 0,
        callTranscript: callData.transcript || ''
      };

      return {
        callData,
        detailedAnalysis: finalAnalysis,
        overallScore: finalAnalysis.overallScore || 0,
        // Immigration-specific scores
        relevanceScore: finalAnalysis.relevanceScore || 0,
        completenessScore: finalAnalysis.completenessScore || 0,
        clarityScore: finalAnalysis.clarityScore || 0,
        credibilityScore: finalAnalysis.credibilityScore || 0,
        // Language metrics (aligned with VoiceSimulation)
        fluencyScore: finalAnalysis.fluencyScore || 0,
        grammarScore: finalAnalysis.grammarScore || 0,
        vocabularyScore: finalAnalysis.vocabularyScore || 0,
        pronunciationScore: finalAnalysis.pronunciationScore || 0,
        coherenceScore: finalAnalysis.coherenceScore || 0,
        tensesScore: finalAnalysis.tensesScore || 0,
        detectedTenses: finalAnalysis.detectedTenses || [],
        tenseErrors: finalAnalysis.tenseErrors || [],
        feedback: finalAnalysis.comprehensiveFeedback || finalAnalysis.feedback || ''
      };
    } catch (error) {
      console.error('Error processing immigration call results:', error);
      throw new Error('Failed to process immigration call results');
    }
  }

  // Analyze immigration transcript using AI (immigration-specific criteria)
  private async analyzeImmigrationTranscript(transcript: string, session: any): Promise<any> {
    if (!transcript || transcript.trim().length === 0) {
      // Return default scores if no transcript
      return {
        overallScore: 0,
        relevanceScore: 0,
        completenessScore: 0,
        clarityScore: 0,
        languageScore: 0,
        credibilityScore: 0,
        feedback: 'Aucune transcription disponible pour l\'analyse'
      };
    }

    const geminiApiKey = process.env.GEMINI_API_KEY;
    if (!geminiApiKey) {
      console.warn('⚠️ Gemini API key not configured for immigration transcript analysis');
      return {
        overallScore: 0,
        relevanceScore: 0,
        completenessScore: 0,
        clarityScore: 0,
        languageScore: 0,
        credibilityScore: 0,
        feedback: 'Configuration API manquante pour l\'analyse'
      };
    }

    try {
      const geminiApiManagerMod = await import('@shared/utils/geminiApiManager');
      const geminiApiManager = geminiApiManagerMod.default;

      const analysisPrompt = `
Analysez cette transcription d'un entretien d'immigration en français et fournissez une évaluation détaillée selon les critères d'immigration ET les compétences linguistiques.

TRANSCRIPTION:
${transcript}

Évaluez selon ces critères (score de 0 à 100 pour chaque):

CRITÈRES D'IMMIGRATION:
1. PERTINENCE: Les réponses sont-elles pertinentes par rapport aux questions posées? Cohérence avec le contexte d'immigration?
2. COMPLÉTUDE: Les réponses sont-elles complètes? Toutes les informations importantes sont-elles fournies?
3. CLARTÉ: Les réponses sont-elles claires et compréhensibles? Structure logique?
4. CRÉDIBILITÉ: Les réponses sont-elles crédibles et cohérentes? Pas de contradictions?

CRITÈRES LINGUISTIQUES (comme TCF/TEF):
5. FLUIDITÉ: Capacité à parler sans hésitations excessives, rythme naturel
6. GRAMMAIRE: Correction grammaticale, structures complexes
7. VOCABULAIRE: Richesse, précision, registre approprié
8. PRONONCIATION: Clarté, accent, intonation (basé sur les répétitions, corrections)
9. COHÉRENCE: Organisation logique des idées, connecteurs, transitions
10. TEMPS VERBAUX: Maîtrise des temps (passé composé, imparfait, futur, conditionnel), concordance des temps


RÉPONDEZ UNIQUEMENT avec un JSON dans ce format exact:
{
  "overallScore": number,  // IMPORTANT: Calculez comme la MOYENNE de tous les 10 scores ci-dessous
  "relevanceScore": number,
  "completenessScore": number,
  "clarityScore": number,
  "credibilityScore": number,
  "fluencyScore": number,
  "grammarScore": number,
  "vocabularyScore": number,
  "pronunciationScore": number,
  "coherenceScore": number,
  "tensesScore": number,
  "detectedTenses": ["liste", "des", "temps", "identifiés"],
  "tenseErrors": ["erreur 1", "erreur 2"],
  "feedback": "Commentaires détaillés et constructifs en français avec recommandations spécifiques pour l'immigration"
}

IMPORTANT: Le overallScore DOIT être la moyenne arithmétique des 10 scores individuels (relevance + completeness + clarity + credibility + fluency + grammar + vocabulary + pronunciation + coherence + tenses) / 10.`;

      const response = await geminiApiManager.makeRequest(async (model) => {
        const result = await model.generateContent(analysisPrompt);
        const response = await result.response;
        return response.text();
      });

      // Parse JSON response
      const jsonMatch = response.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const analysis = JSON.parse(jsonMatch[0]);
        return analysis;
      } else {
        throw new Error('Invalid JSON response from Gemini');
      }
    } catch (error: any) {
      console.error('Error analyzing immigration transcript:', error);
      return {
        overallScore: 0,
        relevanceScore: 0,
        completenessScore: 0,
        clarityScore: 0,
        languageScore: 0,
        credibilityScore: 0,
        feedback: 'Erreur lors de l\'analyse de la transcription'
      };
    }
  }

  // Generate immigration-specific feedback with strengths/weaknesses
  private async generateImmigrationFeedback(transcript: string, session: any): Promise<any> {
    const geminiApiKey = process.env.GEMINI_API_KEY;
    if (!geminiApiKey) {
      return {
        strengths: [],
        weaknesses: [],
        strengthsByCategory: {},
        weaknessesByCategory: {},
        comprehensiveFeedback: 'Analyse détaillée non disponible - API key manquante'
      };
    }

    try {
      const geminiApiManagerMod2 = await import('@shared/utils/geminiApiManager');
      const geminiApiManager = geminiApiManagerMod2.default;

      // Collect all responses from session if available
      const responses = session?.questionResponses ? Array.from(session.questionResponses.values()) : [];

      const feedbackPrompt = `
Analysez cette transcription complète d'un entretien d'immigration en français et fournissez une évaluation détaillée avec forces et faiblesses par catégorie.

TRANSCRIPTION COMPLÈTE:
${transcript}

${responses.length > 0 ? `\nRÉPONSES PAR QUESTION:\n${responses.map((r: any, i: number) =>
        `${i + 1}. Question: ${r.questionText || 'N/A'}\n   Réponse: ${r.studentResponse || 'N/A'}\n`
      ).join('\n')}` : ''}

Fournissez une analyse complète avec:

1. FORCES GLOBALES (liste de 3-5 points forts)
2. FAIBLESSES GLOBALES (liste de 3-5 points à améliorer)

3. ANALYSE PAR CATÉGORIE (critères d'immigration ET linguistiques):
   - PERTINENCE: Forces et faiblesses spécifiques
   - COMPLÉTUDE: Forces et faiblesses spécifiques
   - CLARTÉ: Forces et faiblesses spécifiques
   - CRÉDIBILITÉ: Forces et faiblesses spécifiques
   - FLUIDITÉ: Forces et faiblesses spécifiques
   - GRAMMAIRE: Forces et faiblesses spécifiques
   - VOCABULAIRE: Forces et faiblesses spécifiques
   - PRONONCIATION: Forces et faiblesses spécifiques
   - COHÉRENCE: Forces et faiblesses spécifiques
   - TEMPS VERBAUX: Forces et faiblesses spécifiques

4. RECOMMANDATIONS SPÉCIFIQUES par catégorie (2-3 par catégorie)

5. COMMENTAIRE CONSTRUCTIF GLOBAL avec:
   - Points forts à maintenir
   - Points à améliorer en priorité
   - Plan d'amélioration suggéré pour réussir l'entretien d'immigration

RÉPONDEZ UNIQUEMENT avec un JSON dans ce format exact:
{
  "strengths": ["force globale 1", "force globale 2", "force globale 3", "force globale 4", "force globale 5"],
  "weaknesses": ["faiblesse globale 1", "faiblesse globale 2", "faiblesse globale 3", "faiblesse globale 4", "faiblesse globale 5"],
  "strengthsByCategory": {
    "relevance": ["force pertinence 1", "force pertinence 2"],
    "completeness": ["force complétude 1", "force complétude 2"],
    "clarity": ["force clarté 1", "force clarté 2"],
    "credibility": ["force crédibilité 1", "force crédibilité 2"],
    "fluency": ["force fluidité 1", "force fluidité 2"],
    "grammar": ["force grammaire 1", "force grammaire 2"],
    "vocabulary": ["force vocabulaire 1", "force vocabulaire 2"],
    "pronunciation": ["force prononciation 1", "force prononciation 2"],
    "coherence": ["force cohérence 1", "force cohérence 2"],
    "tenses": ["force temps verbaux 1", "force temps verbaux 2"]
  },
  "weaknessesByCategory": {
    "relevance": ["faiblesse pertinence 1", "faiblesse pertinence 2"],
    "completeness": ["faiblesse complétude 1", "faiblesse complétude 2"],
    "clarity": ["faiblesse clarté 1", "faiblesse clarté 2"],
    "credibility": ["faiblesse crédibilité 1", "faiblesse crédibilité 2"],
    "fluency": ["faiblesse fluidité 1", "faiblesse fluidité 2"],
    "grammar": ["faiblesse grammaire 1", "faiblesse grammaire 2"],
    "vocabulary": ["faiblesse vocabulaire 1", "faiblesse vocabulaire 2"],
    "pronunciation": ["faiblesse prononciation 1", "faiblesse prononciation 2"],
    "coherence": ["faiblesse cohérence 1", "faiblesse cohérence 2"],
    "tenses": ["faiblesse temps verbaux 1", "faiblesse temps verbaux 2"]
  },
  "recommendationsByCategory": {
    "relevance": ["recommandation pertinence 1", "recommandation pertinence 2"],
    "completeness": ["recommandation complétude 1", "recommandation complétude 2"],
    "clarity": ["recommandation clarté 1", "recommandation clarté 2"],
    "credibility": ["recommandation crédibilité 1", "recommandation crédibilité 2"],
    "fluency": ["recommandation fluidité 1", "recommandation fluidité 2"],
    "grammar": ["recommandation grammaire 1", "recommandation grammaire 2"],
    "vocabulary": ["recommandation vocabulaire 1", "recommandation vocabulaire 2"],
    "pronunciation": ["recommandation prononciation 1", "recommandation prononciation 2"],
    "coherence": ["recommandation cohérence 1", "recommandation cohérence 2"],
    "tenses": ["recommandation temps verbaux 1", "recommandation temps verbaux 2"]
  },
  "comprehensiveFeedback": "Commentaire constructif et détaillé de 200-300 mots en français avec plan d'amélioration pour l'entretien d'immigration"
}`;

      const response = await geminiApiManager.makeRequest(async (model) => {
        const result = await model.generateContent(feedbackPrompt);
        const response = await result.response;
        return response.text();
      });

      // Parse JSON response
      const jsonMatch = response.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const detailedFeedback = JSON.parse(jsonMatch[0]);
        return detailedFeedback;
      } else {
        throw new Error('Invalid JSON response from Gemini');
      }
    } catch (error: any) {
      console.error('Error generating immigration feedback:', error);
      return {
        strengths: [],
        weaknesses: [],
        strengthsByCategory: {},
        weaknessesByCategory: {},
        comprehensiveFeedback: 'Analyse détaillée non disponible'
      };
    }
  }

  // Generate detailed feedback with strengths/weaknesses by category using Mistral AI (for voice simulation)
  private async generateDetailedFeedback(
    transcript: string,
    session: any
  ): Promise<any> {
    try {
      const mistralApiManagerMod = await import('@shared/utils/mistralApiManager');
      const mistralApiManager = mistralApiManagerMod.default;

      // Collect all responses from session if available
      const responses = session?.questionResponses ? Array.from(session.questionResponses.values()) : [];

      const feedbackPrompt = `
Analysez cette transcription complète d'un entretien oral en français et fournissez une évaluation détaillée avec forces et faiblesses par catégorie.

TRANSCRIPTION COMPLÈTE:
${transcript}

${responses.length > 0 ? `\nRÉPONSES PAR QUESTION:\n${responses.map((r: any, i: number) =>
        `${i + 1}. Question (${r.questionLevel || 'N/A'} - ${r.questionCategory || 'GENERAL'}): ${r.questionText}\n   Réponse: ${r.studentResponse}\n   Score moyen: ${r.analysis ? ((r.analysis.fluencyScore + r.analysis.grammarScore + r.analysis.vocabularyScore + r.analysis.pronunciationScore + r.analysis.coherenceScore) / 5).toFixed(1) : 'N/A'}\n`
      ).join('\n')}` : ''}

Fournissez une analyse complète avec:

1. FORCES GLOBALES (liste de 3-5 points forts)
2. FAIBLESSES GLOBALES (liste de 3-5 points à améliorer)

3. ANALYSE PAR CATÉGORIE:
   - GRAMMAIRE: Forces et faiblesses spécifiques
   - VOCABULAIRE: Forces et faiblesses spécifiques
   - FLUIDITÉ: Forces et faiblesses spécifiques
   - PRONONCIATION: Forces et faiblesses spécifiques
   - COHÉRENCE: Forces et faiblesses spécifiques

4. RECOMMANDATIONS SPÉCIFIQUES par catégorie (2-3 par catégorie)

5. COMMENTAIRE CONSTRUCTIF GLOBAL avec:
   - Points forts à maintenir
   - Points à améliorer en priorité
   - Plan d'amélioration suggéré

RÉPONDEZ UNIQUEMENT avec un JSON dans ce format exact:
{
  "strengths": ["force globale 1", "force globale 2", "force globale 3", "force globale 4", "force globale 5"],
  "weaknesses": ["faiblesse globale 1", "faiblesse globale 2", "faiblesse globale 3", "faiblesse globale 4", "faiblesse globale 5"],
  "strengthsByCategory": {
    "grammar": ["force grammaire 1", "force grammaire 2"],
    "vocabulary": ["force vocabulaire 1", "force vocabulaire 2"],
    "fluency": ["force fluidité 1", "force fluidité 2"],
    "pronunciation": ["force prononciation 1"],
    "coherence": ["force cohérence 1", "force cohérence 2"],
    "tenses": ["force temps 1"]
  },
  "weaknessesByCategory": {
    "grammar": ["faiblesse grammaire 1", "faiblesse grammaire 2"],
    "vocabulary": ["faiblesse vocabulaire 1", "faiblesse vocabulaire 2"],
    "fluency": ["faiblesse fluidité 1", "faiblesse fluidité 2"],
    "pronunciation": ["faiblesse prononciation 1"],
    "coherence": ["faiblesse cohérence 1", "faiblesse cohérence 2"],
    "tenses": ["faiblesse temps 1"]
  },
  "recommendationsByCategory": {
    "grammar": ["recommandation grammaire 1", "recommandation grammaire 2"],
    "vocabulary": ["recommandation vocabulaire 1", "recommandation vocabulaire 2"],
    "fluency": ["recommandation fluidité 1", "recommandation fluidité 2"],
    "pronunciation": ["recommandation prononciation 1"],
    "coherence": ["recommandation cohérence 1", "recommandation cohérence 2"],
    "tenses": ["recommandation temps 1"]
  },
  "comprehensiveFeedback": "Commentaire constructif et détaillé de 200-300 mots en français avec plan d'amélioration"
}`;

      const systemPrompt = 'Tu es un expert en évaluation de français pour les tests TCF/TEF/FLS/FLE. Fournis des analyses détaillées avec forces et faiblesses par catégorie. Réponds UNIQUEMENT avec un JSON valide, sans texte supplémentaire.';

      const feedbackText = await mistralApiManager.generateContent(feedbackPrompt, {
        systemPrompt: systemPrompt,
        model: process.env.MISTRAL_MODEL || 'mistral-small-latest',
        temperature: 0.3,
        maxTokens: 2000
      });

      // Extract JSON from response (Mistral may include markdown code blocks)
      const jsonMatch = feedbackText.match(/\{[\s\S]*\}/);
      const jsonText = jsonMatch ? jsonMatch[0] : feedbackText;
      const detailedFeedback = JSON.parse(jsonText);

      return detailedFeedback;
    } catch (error: any) {
      console.error('Error generating detailed feedback with Mistral AI:', error.message || error);
      return {
        strengths: [],
        weaknesses: [],
        strengthsByCategory: {},
        weaknessesByCategory: {},
        comprehensiveFeedback: 'Analyse détaillée non disponible'
      };
    }
  }

  // Analyze transcript using Mistral AI (for voice simulation)
  private async analyzeTranscript(transcript: string): Promise<any> {
    if (!transcript || transcript.trim().length === 0) {
      throw new Error('No transcript available for analysis');
    }

    try {
      const mistralApiManager = require('@shared/utils/mistralApiManager');

      const analysisPrompt = `
Analysez cette transcription d'un entretien oral en français pour les tests TCF/TEF et fournissez une évaluation détaillée.

TRANSCRIPTION:
${transcript}

Évaluez selon ces 5 critères (score de 0 à 100 pour chaque):

1. FLUIDITÉ: Capacité à parler sans hésitations excessives, rythme naturel
2. GRAMMAIRE: Correction grammaticale, structures complexes
3. VOCABULAIRE: Richesse, précision, registre approprié
4. PRONONCIATION: Clarté, accent, intonation (basé sur les répétitions, corrections)
6. TEMPS VERBAUX: Maîtrise des temps (passé composé, imparfait, futur, conditionnel), concordance des temps


Répondez UNIQUEMENT avec un JSON dans ce format exact:
{
  "overallScore": number,  // IMPORTANT: Calculez comme la MOYENNE de tous les 6 scores ci-dessous
  "fluencyScore": number,
  "grammarScore": number,
  "vocabularyScore": number,
  "pronunciationScore": number,
  "coherenceScore": number,
  "tensesScore": number,
  "detectedTenses": ["liste", "des", "temps", "identifiés"],
  "tenseErrors": ["erreur 1", "erreur 2"],
  "feedback": "Commentaires détaillés et constructifs en français avec recommandations spécifiques"
}

IMPORTANT: Le overallScore DOIT être la moyenne arithmétique des 6 scores linguistiques (fluency + grammar + vocabulary + pronunciation + coherence + tenses) / 6.`;

      const systemPrompt = 'Tu es un expert en évaluation de français pour les tests TCF/TEF/FLS/FLE. Analyse les transcriptions et fournis des évaluations précises et constructives. Réponds UNIQUEMENT avec un JSON valide, sans texte supplémentaire.';

      const analysisText = await mistralApiManager.generateContent(analysisPrompt, {
        systemPrompt: systemPrompt,
        model: process.env.MISTRAL_MODEL || 'mistral-small-latest',
        temperature: 0.3,
        maxTokens: 1000
      });

      // Parse the JSON response
      try {
        // Extract JSON from response (Mistral may include markdown code blocks)
        const jsonMatch = analysisText.match(/\{[\s\S]*\}/);
        const jsonText = jsonMatch ? jsonMatch[0] : analysisText;
        const analysis = JSON.parse(jsonText);

        // Validate the response structure
        if (!analysis.overallScore || !analysis.fluencyScore || !analysis.grammarScore ||
          !analysis.vocabularyScore || !analysis.pronunciationScore || !analysis.coherenceScore) {
          throw new Error('Invalid analysis response structure');
        }

        return analysis;
      } catch (parseError) {
        console.error('Error parsing Mistral AI analysis response:', parseError);
        throw new Error('Failed to parse AI analysis response');
      }

    } catch (error: any) {
      console.error('Error analyzing transcript with Mistral AI:', error.message || error);
      throw new Error(`Failed to analyze transcript: ${error.message || 'Unknown error'}`);
    }
  }

  // Cache for progressive questions to avoid database hits on every simulation
  private static progressiveQuestionsCache: {
    data: {
      personalInfo: any[];
      byLevel: { A1: any[]; A2: any[]; B1: any[]; B2: any[]; C1: any[]; C2: any[] };
      byCategory: Record<string, any[]>;
    };
    timestamp: number;
  } | null = null;

  private static readonly CACHE_TTL = 15 * 60 * 1000; // 15 minutes cache

  // Get progressive questions from question bank - optimized with caching
  async getProgressiveQuestions(): Promise<{
    personalInfo: any[];
    byLevel: { A1: any[]; A2: any[]; B1: any[]; B2: any[]; C1: any[]; C2: any[] };
    byCategory: Record<string, any[]>;
  }> {
    try {
      // Check cache first
      const now = Date.now();
      if (VapiService.progressiveQuestionsCache &&
        (now - VapiService.progressiveQuestionsCache.timestamp) < VapiService.CACHE_TTL) {
        console.log(`⚡ Using cached progressive questions (${VapiService.progressiveQuestionsCache.data.byLevel.A1.length + VapiService.progressiveQuestionsCache.data.byLevel.A2.length + VapiService.progressiveQuestionsCache.data.byLevel.B1.length + VapiService.progressiveQuestionsCache.data.byLevel.B2.length} total questions)`);
        return VapiService.progressiveQuestionsCache.data;
      }

      console.log(`🔍 Fetching progressive questions from database (cache expired or empty)`);

      // Get question banks from database - optimized query
      const questionBanks = await prisma.questionBank.findMany({
        where: {
          isActive: true
        },
        select: {
          id: true,
          title: true,
          extractedQuestions: true,
          level: true,
          category: true
        },
        orderBy: {
          createdAt: 'desc'
        },
        take: 50 // Limit to prevent massive queries
      });

      console.log(`📚 Found ${questionBanks.length} question banks in database`);

      // Organize questions by level
      const questionsByLevel: { A1: any[]; A2: any[]; B1: any[]; B2: any[]; C1: any[]; C2: any[] } = {
        A1: [],
        A2: [],
        B1: [],
        B2: [],
        C1: [],
        C2: []
      };

      // Organize questions by category
      const questionsByCategory: Record<string, any[]> = {};

      // Personal info questions (A1 level, GENERAL category) - starting questions
      const personalInfoQuestions: any[] = [];

      // Extract questions from extractedQuestions field
      questionBanks.forEach(bank => {
        let bankQuestions: any[] = [];

        if (bank.extractedQuestions && Array.isArray(bank.extractedQuestions)) {
          bankQuestions = bank.extractedQuestions as any[];
        } else if (bank.extractedQuestions && typeof bank.extractedQuestions === 'object') {
          const data = bank.extractedQuestions as any;
          if (data.questions && Array.isArray(data.questions)) {
            bankQuestions = data.questions;
          }
        }

        bankQuestions.forEach((q: any) => {
          const questionLevel = (q.level || bank.level || 'B1').toString().toUpperCase();
          const questionCategory = (q.category || bank.category || 'GENERAL').toString();

          // Add to level-based organization
          if (questionLevel === 'A1' || questionLevel === 'A1-A2') {
            questionsByLevel.A1.push(q);
          } else if (questionLevel === 'A2') {
            questionsByLevel.A2.push(q);
          } else if (questionLevel === 'B1' || questionLevel === 'B1-B2') {
            questionsByLevel.B1.push(q);
          } else if (questionLevel === 'B2') {
            questionsByLevel.B2.push(q);
          } else if (questionLevel === 'C1' || questionLevel === 'B2-C1') {
            questionsByLevel.C1.push(q);
          } else if (questionLevel === 'C2' || questionLevel === 'C1-C2') {
            questionsByLevel.C2.push(q);
          }

          // Add to category-based organization
          if (!questionsByCategory[questionCategory]) {
            questionsByCategory[questionCategory] = [];
          }
          questionsByCategory[questionCategory].push(q);

          // Extract personal info questions (A1 level, about name, age, gender, profession, family)
          if (
            questionLevel === 'A1' &&
            questionCategory === 'GENERAL' &&
            (q.question || q.text || q.questionText) &&
            typeof (q.question || q.text || q.questionText) === 'string'
          ) {
            const questionText = (q.question || q.text || q.questionText).toLowerCase();
            if (
              questionText.includes('nom') ||
              questionText.includes('prénom') ||
              questionText.includes('appelle') ||
              questionText.includes('âge') ||
              questionText.includes('vie') ||
              questionText.includes('ans') ||
              questionText.includes('sexe') ||
              questionText.includes('genre') ||
              questionText.includes('profession') ||
              questionText.includes('travail') ||
              questionText.includes('métier') ||
              questionText.includes('famille') ||
              questionText.includes('frère') ||
              questionText.includes('sœur') ||
              questionText.includes('sibling') ||
              questionText.includes('présente')
            ) {
              personalInfoQuestions.push(q);
            }
          }
        });
      });

      console.log(`📊 Questions organized:`);
      console.log(`   - Personal Info (A1): ${personalInfoQuestions.length}`);
      console.log(`   - A1 Level: ${questionsByLevel.A1.length}`);
      console.log(`   - A2 Level: ${questionsByLevel.A2.length}`);
      console.log(`   - B1 Level: ${questionsByLevel.B1.length}`);
      console.log(`   - B2 Level: ${questionsByLevel.B2.length}`);
      console.log(`   - C1 Level: ${questionsByLevel.C1.length}`);
      console.log(`   - C2 Level: ${questionsByLevel.C2.length}`);
      console.log(`   - Categories: ${Object.keys(questionsByCategory).length}`);

      // If no questions found, use fallback
      const totalQuestions = questionsByLevel.A1.length + questionsByLevel.A2.length +
        questionsByLevel.B1.length + questionsByLevel.B2.length +
        questionsByLevel.C1.length + questionsByLevel.C2.length;

      if (totalQuestions === 0) {
        console.log('⚠️ No questions found in database, using fallback questions');
        const fallback = this.getDefaultProgressiveQuestions();
        return fallback;
      }

      const result = {
        personalInfo: personalInfoQuestions,
        byLevel: questionsByLevel,
        byCategory: questionsByCategory
      };

      // Cache the result
      VapiService.progressiveQuestionsCache = {
        data: result,
        timestamp: now
      };

      console.log(`📚 Progressive questions organized and cached successfully`);
      return result;

    } catch (error) {
      console.error('❌ Error getting progressive questions:', error);
      console.log('🔄 Falling back to default questions');
      return this.getDefaultProgressiveQuestions();
    }
  }

  // Legacy method for backward compatibility - now uses progressive system
  async getRandomQuestions(level: string = 'B1', count: number = 10): Promise<any[]> {
    const progressive = await this.getProgressiveQuestions();

    // Return questions from requested level
    let questions: any[] = [];
    const levelUpper = level.toUpperCase();

    if (levelUpper === 'A1') questions = progressive.byLevel.A1;
    else if (levelUpper === 'A2') questions = progressive.byLevel.A2;
    else if (levelUpper === 'B1') questions = progressive.byLevel.B1;
    else if (levelUpper === 'B2') questions = progressive.byLevel.B2;
    else if (levelUpper === 'C1') questions = progressive.byLevel.C1.length ? progressive.byLevel.C1 : progressive.byLevel.B2;
    else if (levelUpper === 'C2') questions = progressive.byLevel.C2.length ? progressive.byLevel.C2 : (progressive.byLevel.C1.length ? progressive.byLevel.C1 : progressive.byLevel.B2);
    else questions = progressive.byLevel.B1; // Default to B1

    // Shuffle and return requested count
    const shuffled = questions.sort(() => 0.5 - Math.random());
    return shuffled.slice(0, count);
  }

  // Default progressive questions (only used when no question banks exist)
  private getDefaultProgressiveQuestions(): {
    personalInfo: any[];
    byLevel: { A1: any[]; A2: any[]; B1: any[]; B2: any[]; C1: any[]; C2: any[] };
    byCategory: Record<string, any[]>;
  } {
    console.log('⚠️ Using emergency fallback progressive questions - no question banks found in database');

    // Personal info questions (A1 level) - START HERE
    const personalInfoQuestions = [
      {
        id: 'personal_1',
        question: "Bonjour ! Comment vous appelez-vous ?",
        text: "Bonjour ! Comment vous appelez-vous ?",
        category: "GENERAL",
        level: "A1"
      },
      {
        id: 'personal_2',
        question: "Quel est votre âge ?",
        text: "Quel est votre âge ?",
        category: "GENERAL",
        level: "A1"
      },
      {
        id: 'personal_3',
        question: "Quelle est votre profession ?",
        text: "Quelle est votre profession ?",
        category: "GENERAL",
        level: "A1"
      },
      {
        id: 'personal_4',
        question: "Avez-vous des frères et sœurs ?",
        text: "Avez-vous des frères et sœurs ?",
        category: "GENERAL",
        level: "A1"
      },
      {
        id: 'personal_5',
        question: "Où habitez-vous ?",
        text: "Où habitez-vous ?",
        category: "GENERAL",
        level: "A1"
      }
    ];

    // A1 level questions
    const a1Questions = [
      ...personalInfoQuestions,
      {
        id: 'a1_1',
        question: "Que faites-vous pendant votre temps libre ?",
        text: "Que faites-vous pendant votre temps libre ?",
        category: "GENERAL",
        level: "A1"
      },
      {
        id: 'a1_2',
        question: "Quels sont vos hobbies ?",
        text: "Quels sont vos hobbies ?",
        category: "GENERAL",
        level: "A1"
      }
    ];

    // A2 level questions
    const a2Questions = [
      {
        id: 'a2_1',
        question: "Parlez-moi de votre famille.",
        text: "Parlez-moi de votre famille.",
        category: "GENERAL",
        level: "A2"
      },
      {
        id: 'a2_2',
        question: "Décrivez votre journée typique.",
        text: "Décrivez votre journée typique.",
        category: "GENERAL",
        level: "A2"
      },
      {
        id: 'a2_3',
        question: "Qu'est-ce que vous aimez faire le weekend ?",
        text: "Qu'est-ce que vous aimez faire le weekend ?",
        category: "GENERAL",
        level: "A2"
      }
    ];

    // B1 level questions
    const b1Questions = [
      {
        id: 'b1_1',
        question: "Parlez-moi de vos projets d'avenir.",
        text: "Parlez-moi de vos projets d'avenir.",
        category: "GENERAL",
        level: "B1"
      },
      {
        id: 'b1_2',
        question: "Quelle est votre expérience professionnelle ?",
        text: "Quelle est votre expérience professionnelle ?",
        category: "WORK",
        level: "B1"
      },
      {
        id: 'b1_3',
        question: "Pourquoi apprenez-vous le français ?",
        text: "Pourquoi apprenez-vous le français ?",
        category: "GENERAL",
        level: "B1"
      },
      {
        id: 'b1_4',
        question: "Parlez-moi de vos projets d'immigration.",
        text: "Parlez-moi de vos projets d'immigration.",
        category: "IMMIGRATION",
        level: "B1"
      }
    ];

    // B2 level questions
    const b2Questions = [
      {
        id: 'b2_1',
        question: "Comment envisagez-vous votre intégration dans la société francophone ?",
        text: "Comment envisagez-vous votre intégration dans la société francophone ?",
        category: "IMMIGRATION",
        level: "B2"
      },
      {
        id: 'b2_2',
        question: "Quels sont les défis que vous anticipez dans votre nouveau pays ?",
        text: "Quels sont les défis que vous anticipez dans votre nouveau pays ?",
        category: "IMMIGRATION",
        level: "B2"
      },
      {
        id: 'b2_3',
        question: "Décrivez votre vision de carrière à long terme.",
        text: "Décrivez votre vision de carrière à long terme.",
        category: "WORK",
        level: "B2"
      }
    ];

    const c1Questions = [
      {
        id: 'c1_1',
        question: "Quels sacrifices êtes-vous prêt à consentir pour réussir votre projet d'immigration ?",
        text: "Quels sacrifices êtes-vous prêt à consentir pour réussir votre projet d'immigration ?",
        category: "IMMIGRATION",
        level: "C1"
      },
      {
        id: 'c1_2',
        question: "Analysez un obstacle majeur que vous avez surmonté et expliquez comment cela vous prépare à vivre dans un nouveau pays.",
        text: "Analysez un obstacle majeur que vous avez surmonté et expliquez comment cela vous prépare à vivre dans un nouveau pays.",
        category: "GENERAL",
        level: "C1"
      }
    ];

    const c2Questions = [
      {
        id: 'c2_1',
        question: "Défendez votre projet d'immigration face à un jury sceptique: quels arguments irréfutables pouvez-vous avancer ?",
        text: "Défendez votre projet d'immigration face à un jury sceptique: quels arguments irréfutables pouvez-vous avancer ?",
        category: "IMMIGRATION",
        level: "C2"
      },
      {
        id: 'c2_2',
        question: "Expliquez comment vous pourriez contribuer à résoudre un enjeu socio-économique dans votre futur pays d'accueil.",
        text: "Expliquez comment vous pourriez contribuer à résoudre un enjeu socio-économique dans votre futur pays d'accueil.",
        category: "WORK",
        level: "C2"
      }
    ];

    const byCategory: Record<string, any[]> = {
      GENERAL: [...a1Questions.filter(q => q.category === 'GENERAL'), ...a2Questions.filter(q => q.category === 'GENERAL'), ...b1Questions.filter(q => q.category === 'GENERAL')],
      WORK: [
        ...b1Questions.filter(q => q.category === 'WORK'),
        ...b2Questions.filter(q => q.category === 'WORK'),
        ...c2Questions.filter(q => q.category === 'WORK')
      ],
      IMMIGRATION: [
        ...b1Questions.filter(q => q.category === 'IMMIGRATION'),
        ...b2Questions.filter(q => q.category === 'IMMIGRATION'),
        ...c1Questions.filter(q => q.category === 'IMMIGRATION'),
        ...c2Questions.filter(q => q.category === 'IMMIGRATION')
      ]
    };

    return {
      personalInfo: personalInfoQuestions,
      byLevel: {
        A1: a1Questions,
        A2: a2Questions,
        B1: b1Questions,
        B2: b2Questions,
        C1: c1Questions,
        C2: c2Questions
      },
      byCategory
    };
  }

  // Legacy method for backward compatibility
  private getDefaultQuestions(level: string = 'B1', count: number = 10): any[] {
    const progressive = this.getDefaultProgressiveQuestions();
    let questions: any[] = [];

    const levelUpper = level.toUpperCase();
    if (levelUpper === 'A1') questions = progressive.byLevel.A1;
    else if (levelUpper === 'A2') questions = progressive.byLevel.A2;
    else if (levelUpper === 'B1') questions = progressive.byLevel.B1;
    else if (levelUpper === 'B2') questions = progressive.byLevel.B2;
    else if (levelUpper === 'C1') questions = progressive.byLevel.C1.length ? progressive.byLevel.C1 : progressive.byLevel.B2;
    else if (levelUpper === 'C2') questions = progressive.byLevel.C2.length ? progressive.byLevel.C2 : progressive.byLevel.C1.length ? progressive.byLevel.C1 : progressive.byLevel.B2;
    else questions = progressive.byLevel.B1;

    return questions.slice(0, count);
  }
}

export default new VapiService();
