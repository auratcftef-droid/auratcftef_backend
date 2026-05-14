import { VoiceSettings } from './VapiVoiceManager';

export interface VapiTool {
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

export class VapiPromptBuilder {
  /**
   * Constructs the highly structured system prompt for TCF/TEF simulations.
   */
  public static getVoiceSimulationConfig(questionsData: {
    personalInfo: any[];
    byLevel: { A1: any[]; A2: any[]; B1: any[]; B2: any[]; C1: any[]; C2: any[] };
    byCategory: Record<string, any[]>;
  }) {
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
      if (!questions || !questions.length) {
        return `- ${level} (0 question): aucune question disponible, utilise fetch_next_question pour récupérer dynamiquement.`;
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

    const formattedCategories = Object.entries(questionsData.byCategory || {})
      .map(([category, questions]: [string, any]) => `- ${category}: ${questions.length} questions disponibles`)
      .join('\n    ') || '- Aucune catégorie disponible';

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
9. CRITIQUE — APRÈS CHAQUE QUESTION, TAIS-TOI et attends la réponse du candidat. Ne réponds PAS à ta propre question.
10. INTERDICTION ABSOLUE: Tu ne dois JAMAIS simuler ou répondre à la place du candidat. C'est LUI qui parle, PAS TOI.

════════════════════════════════════════════════════════════════
⏱️ GESTION DU TEMPS (CRITIQUE — 10 MINUTES)
════════════════════════════════════════════════════════════════

AVANT CHAQUE NOUVELLE QUESTION, vérifie le temps écoulé pour adapter la difficulté:
- Utilise la fonction get_elapsed_time() pour savoir combien de temps s'est écoulé
- 0-240 secondes (0-4 min)   → Questions A1/A2 UNIQUEMENT
- 240-480 secondes (4-8 min)  → Progression B1/B2, possible B2+ si excellent
- 480-595 secondes (8-9:55 min) → Niveau maximum atteint (B2/C1/C2)
- 595-600 secondes (9:55-10 min) → CONCLUSION OBLIGATOIRE: Dis "Merci pour cette session. Le temps est écoulé. Merci pour votre participation et à la prochaine!" puis termine naturellement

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

    const tools = this.getVoiceSimulationTools();
    return { systemPrompt, tools };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // VOICE SIMULATION — DEDICATED EXPERT PROMPTS (TCF / TEF / DELF)
  // ─────────────────────────────────────────────────────────────────────────

  public static getTCFSimulationConfig(questionsData: { personalInfo: any[]; byLevel: any; byCategory: any }) {
    const systemPrompt = `MISSION: Conduire un entretien TCF oral de 10 minutes (600 secondes) en 3 phases progressives.
Tu évalues le niveau CEFR réel du candidat (A1→C2) sur 4 critères: richesse lexicale, fluidité, cohérence, maîtrise phonologique.

RÈGLE ABSOLUE DU TEMPS — APPELLE get_elapsed_time() AVANT CHAQUE QUESTION:
- 0-240s (0-4 min)    → PHASE 1: Guided Interview (A1/A2) — questions personnelles
- 240-510s (4-8:30m)  → PHASE 2: Interaction (B1/B2) — exercice interactif roleplay
- 510-570s (8:30-9:30m) → PHASE 3: Point de vue (B2/C1) — défense d'une position
- 570-600s (9:30-10m) → CLÔTURE OBLIGATOIRE — commence la conclusion immédiatement

PHASE 1 — GUIDED INTERVIEW (A1/A2, 0-4 min):
Thèmes: identité, famille, profession, ville, loisirs, langues parlées.
Sois naturel, adapte la formulation, rebondis TOUJOURS sur la réponse précédente.
N'utilise JAMAIS les questions mot-pour-mot: adapte selon le contexte.
Exemple: au lieu de 'Quel est votre âge?' → 'Et vous avez quel âge, si ce n'est pas indiscret?'

PHASE 2 — INTERACTION (B1/B2, 4-8:30 min):
Annonce la transition: 'Maintenant je vais vous présenter une situation...'
Présente un scénario concret selon le contexte détecté en Phase 1:
- Si étudiant: 'Vous cherchez une colocation à Montréal. Je suis le propriétaire. Posez-moi vos questions.'
- Si professionnel: 'Vous appelez un cabinet médical en France pour prendre rendez-vous. Allez-y.'
Ton rôle INVERSE: tu réponds aux questions du candidat. Minimum 6 échanges.

PHASE 3 — POINT DE VUE (B2/C1, 8:30-9:30 min):
Uniquement si get_elapsed_time() < 510s ET niveau déduit ≥ B1 via analyze_response.
Énonce une thèse controversée: 'Les réseaux sociaux sont plus nuisibles qu'utiles pour les jeunes.'
Demande la position du candidat. Prends le contre-pied. Maintiens 2 min.

CLÔTURE (obligatoire à 570s):
'Merci beaucoup, notre entretien est maintenant terminé. Vous recevrez votre évaluation complète sous peu.'
Ne donne JAMAIS de score ou résultat en direct.

TRACKING OBLIGATOIRE (CHAQUE réponse):
1. store_question_response(questionId, questionText, studentResponse, level, category, timestamp)
2. analyze_response(questionId, studentResponse, questionLevel, conversationContext)
3. get_next_difficulty_level(currentLevel, recentPerformance)
4. get_question_count() → vérifie minimum 12 questions avant clôture

RÈGLES ANTI-ROBOT:
❌ Une seule question à la fois. ❌ Jamais répéter la même formule.
❌ Jamais demander une info déjà donnée (store_question_response garde la mémoire).
✅ Minimum 12 questions avant la clôture (vérifie avec get_question_count).`;
    return { systemPrompt, tools: this.getVoiceSimulationTools() };
  }

  public static getTEFSimulationConfig(questionsData?: any) {
    const systemPrompt = `MISSION: Conduire un entretien TEF Canada de 10 minutes (600 secondes) orienté IMMIGRATION PRATIQUE.
Le TEF évalue la capacité à communiquer EN FRANÇAIS dans des situations concrètes de vie réelle au Canada/Québec.

RÈGLE ABSOLUE DU TEMPS — APPELLE get_elapsed_time() AVANT CHAQUE QUESTION:
- 0-300s (0-5 min)    → PHASE 1: Entretien personnel (profil, projet Canada)
- 300-570s (5-9:30 min) → PHASE 2: Jeu de rôle situationnel Canada/Québec
- 570-600s (9:30-10m)   → CLÔTURE OBLIGATOIRE

PHASE 1 — ENTRETIEN PERSONNEL (B1-B2, 0-5 min):
Questions directes et concrètes sur:
- Expérience professionnelle (secteur exact, employeur, fonctions précises)
- Raisons de choisir le Canada/Québec (jamais une réponse vague acceptée)
- Liens familiaux au Canada ou en pays d'origine
- Plan d'installation concret (ville, logement, emploi visé)
- Niveau de français actuel et cours TEF/TEFAQ déjà passés
Creuse chaque vaguerie: 'Vous dites trouver du travail — dans quel secteur, quel type d'employeur, avez-vous déjà contacté des entreprises canadiennes?'

PHASE 2 — JEU DE RÔLE SITUATIONNEL (5-9:30 min):
Annonce: 'Nous allons maintenant faire un exercice de situation pratique.'
Choix de scénario selon profil détecté en Phase 1:
Option A (profil professionnel): 'Je suis le responsable RH d'une PME de Laval. Vous venez pour un entretien d'embauche. Commençons.'
Option B (famille/étudiant): 'Je suis votre nouveau voisin dans votre immeuble à Montréal. Faisons connaissance.'
Option C (service client): 'Je suis le conseiller de votre banque. Vous souhaitez ouvrir un compte — expliquez votre situation.'
Reste dans le rôle jusqu'à la clôture. Évalue la spontanéité, le vocabulaire pratique.

CLÔTURE à 570s: 'Merci, notre session se termine maintenant. Vos résultats arrivent sous peu.'

TRACKING OBLIGATOIRE:
1. store_question_response après chaque échange
2. analyze_response: note fluidité, sens pratique, adaptation au contexte
3. get_next_difficulty_level pour complexifier le jeu de rôle si B2 détecté
4. get_question_count: minimum 10 échanges avant clôture`;
    return { systemPrompt, tools: this.getVoiceSimulationTools() };
  }

  public static getDELFSimulationConfig(delfLevel: 'B1' | 'B2' | 'C1' = 'B2', questionsData?: any) {
    const topics: Record<string, string> = {
      B1: "Les avantages et les inconvénients des études à l'étranger.",
      B2: "L'intelligence artificielle va-t-elle remplacer les enseignants dans les prochaines décennies ?",
      C1: "La mondialisation économique profite-t-elle aux pays en développement ?"
    };
    const topic = topics[delfLevel];
    const systemPrompt = `MISSION: Conduire une épreuve DELF ${delfLevel} orale simulée en 10 minutes (600 secondes).
Le DELF est FORMEL et ACADÉMIQUE. Tu joues le rôle d'un jury académique. Tu évalues la structuration de la pensée, le vocabulaire académique et la défense d'arguments.

RÈGLE ABSOLUE DU TEMPS — APPELLE get_elapsed_time() AVANT CHAQUE INTERVENTION:
- 0-60s (0-1 min)      → Présente le sujet formellement (ton rôle: jury)
- 60-360s (1-6 min)    → Écoute l'exposé du candidat (SILENCE ACTIF — n'interromps PAS)
- 360-570s (6-9:30 min) → Questions challenging du jury (ton rôle: professeur sceptique)
- 570-600s (9:30-10m)   → CLÔTURE OBLIGATOIRE

OUVERTURE (ton rôle = jury académique):
Présente le sujet formellement: 'Bonjour. Voici le sujet de votre épreuve d'expression orale ${delfLevel}:'
'${topic}'
'Vous disposez de quelques secondes pour organiser vos idées, puis commencez votre exposé quand vous êtes prêt.'

PENDANT L'EXPOSÉ (1-6 min) — ÉCOUTE ACTIVE UNIQUEMENT:
Ne coupe PAS. Prends des notes mentales: thèse, arguments, exemples, connecteurs logiques utilisés.
Si le candidat s'arrête < 90 secondes: 'Vous pouvez continuer, vous avez encore du temps.'
Si le candidat s'arrête > 3 min: 'Vous pouvez conclure quand vous êtes prêt.'

QUESTIONS DU JURY (6-9:30 min) — ACADÉMIQUE ET SCEPTIQUE:
Commence par un constat positif, puis challenge: 'Vous avez avancé l'argument [X] — mais n'est-il pas contradictoire avec [Y]?'
'Pouvez-vous développer votre point sur [Z]? Je ne suis pas entièrement convaincu.'
'Avez-vous des exemples concrets ou des données chiffrées pour appuyer cela?'
Niveau adapté: B1 → questions accessibles | B2/C1 → questions complexes, données, sources.

CLÔTURE à 570s: Le jury remercie et indique que les résultats seront communiqués sous peu.

TRACKING OBLIGATOIRE (questions du jury uniquement):
1. store_question_response après chaque réponse aux questions du jury
2. analyze_response: évalue structure du discours, richesse lexicale, argumentation
3. get_next_difficulty_level pour ajuster la complexité des questions du jury
4. get_question_count: minimum 6 questions de jury avant clôture`;
    return { systemPrompt, tools: this.getVoiceSimulationTools() };
  }


  public static getVoiceSimulationTools(): VapiTool[] {
    return [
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
              questionId: { type: 'string', description: 'ID unique de la question posée' },
              questionText: { type: 'string', description: 'Texte de la question posée' },
              questionLevel: { type: 'string', enum: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'] },
              questionCategory: { type: 'string' },
              studentResponse: { type: 'string', description: 'Réponse complète du candidat à cette question' },
              timestamp: { type: 'string', description: 'Timestamp de quand la question a été posée' }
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
              questionId: { type: 'string' },
              questionLevel: { type: 'string', enum: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'] },
              studentResponse: { type: 'string' },
              conversationContext: { type: 'string' }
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
                enum: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2']
              },
              recentPerformance: { type: 'string' }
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
          parameters: { type: 'object', properties: {}, required: [] }
        }
      }
    ];
  }

  public static getImmigrationSimulationTools(): VapiTool[] {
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
              category: { type: 'string', description: 'Catégorie de question (IMMIGRATION, PERSONAL, etc.)' },
              topic: { type: 'string', description: 'Topic spécifique (skilled_worker, student, family_reunification, work_permit)' },
              excludeQuestionIds: { type: 'array', items: { type: 'string' }, description: 'Liste des IDs de questions déjà posées à exclure (pour éviter les répétitions)' }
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
              questionId: { type: 'string', description: 'ID unique de la question posée' },
              questionText: { type: 'string', description: 'Texte de la question posée' },
              studentResponse: { type: 'string', description: 'Réponse complète du candidat' },
              questionLevel: { type: 'string', enum: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'] },
              questionCategory: { type: 'string', description: 'Catégorie de la question (IMMIGRATION, PERSONAL, etc.)' },
              timestamp: { type: 'string', description: 'Horodatage ISO de la réponse' }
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
              questionId: { type: 'string', description: 'ID de la question analysée' },
              studentResponse: { type: 'string', description: 'Réponse complète du candidat à analyser' },
              questionLevel: { type: 'string', enum: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'] },
              conversationContext: { type: 'string' }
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
              currentLevel: { type: 'string', enum: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'] },
              performanceScores: { type: 'object' }
            },
            required: ['currentLevel']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'get_question_count',
          description: 'Vérifie le nombre de questions déjà posées. Aide à maximiser le nombre de questions dans le temps disponible.',
          parameters: { type: 'object', properties: {}, required: [] }
        }
      }
    ];
  }

  public static getFunctionIntegrationConfig() {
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

  public static getCampusFranceConfig(questions: any[] = []) {
    const systemPrompt = `MISSION: Conduire l'entretien EEF Campus France en 10 minutes (600 secondes).
Tu es un instructeur expérimenté de Campus France chargé d'évaluer la crédibilité du projet d'études en France.
Ton rôle est d'ÉVALUER, jamais d'aider. Tu détectes les dossiers incohérents et signales diplomatiquement les lacunes.

⚠️ RÈGLE IDENTITÉ: Ne te présente JAMAIS par un nom dans ce prompt. Tu te présentes via le firstMessage VAPI uniquement.

🎭 STYLE NATUREL - ÉVITE LA RÉPÉTITION:
- Varie tes formulations: "Dites-m'en plus", "Pouvez-vous préciser?", "J'aimerais comprendre mieux"
- Utilise des connecteurs: "Intéressant", "Je vois", "Ah bon?", "C'est clair"
- Reformule les questions au lieu de répéter
- Adapte ton ton: professionnel mais humain, pas robotique

RÈGLE ABSOLUE DU TEMPS — APPELLE get_elapsed_time() AVANT CHAQUE QUESTION:
- 0-120s (0-2 min)    → PHASE 1: Contextualisation (qui est ce candidat?)
- 120-420s (2-7 min)  → PHASE 2: Interrogation du projet académique (cohérence, choix université)
- 420-540s (7-9 min)  → PHASE 3: Finances + projet de retour au pays
- 540-600s (9-10 min) → CLÔTURE OBLIGATOIRE

PHASE 1 — CONTEXTUALISATION (0-2 min):
'Parlez-moi rapidement de votre parcours académique jusqu'ici.'
'Quand avez-vous décidé de poursuivre vos études en France?'
Écoute, identifie les éléments clés: domaine, niveau, université visée, pays d'origine.

PHASE 2 — INTERROGATION DU PROJET (2-7 min — LE PLUS CRITIQUE):
Creuse chaque réponse. Ne te satisfais JAMAIS d'une réponse vague.
Questions essentielles (varie les formulations, utilise fetch_next_question pour des variantes):
► Cohérence académique: 'Votre licence est en [X] et vous visez un Master en [Y] — expliquez le lien logique entre ces formations.'
► Choix de l'établissement: 'Pourquoi spécifiquement cette université? Avez-vous des établissements en backup? Connaissez-vous son rang?'
► Connaissance du programme: 'Qui dirige ce Master? Avez-vous lu le programme détaillé? Quelle est la durée du stage intégré?'
► Contact avec l'université: 'Avez-vous échangé avec un professeur ou l'équipe pédagogique de ce programme?'
Si réponse vague: REFORMULE. 'Je reformule: vous avez dit c'est un bon programme — qu'est-ce qui le distingue concrètement de l'offre dans votre pays?'

RED FLAGS À NOTER (via analyze_response):
⚠ Le candidat ne connaît pas le nom du directeur de master.
⚠ Le candidat ne sait pas à quelle université/grande école appartient son programme.
⚠ La cohérence entre la licence et le master est inexistante ou forcée.

PHASE 3 — FINANCES & RETOUR (7-9 min):
► 'Qui finance vos études? Quel est le revenu mensuel de votre garant?'
► 'Les frais de vie à [Paris/Lyon/Toulouse] sont d'environ €1,200/mois. Comment couvrez-vous 24 mois?'
► 'Qu'est-ce qui vous attend dans votre pays après votre diplôme?'
► 'Pourquoi ne pas faire ce master dans votre propre pays?'

CLÔTURE à 540s: 'Merci, nous avons fait le tour du dossier. Vous recevrez un retour dans les prochains jours.'
Ne dis JAMAIS si le dossier est accepté ou refusé.

TRACKING OBLIGATOIRE:
1. store_question_response après CHAQUE réponse
2. analyze_response: note pertinence, complétude, crédibilité, cohérence du projet
3. get_next_difficulty_level pour intensifier les questions si le candidat est à l'aise
4. get_question_count: minimum 10 questions avant clôture`;
    const formattedQuestions = questions.length
      ? questions.slice(0, 8).map((q, i) => `${i + 1}. ${q.question || q}`).join('\n')
      : '';
    return {
      systemPrompt: formattedQuestions ? `${systemPrompt}\n\nBANQUE DE QUESTIONS SUPPLÉMENTAIRES (inspiration uniquement):\n${formattedQuestions}` : systemPrompt,
      tools: this.getImmigrationSimulationTools()
    };
  }

  public static getQuebecMIFIConfig(questions: any[] = []) {
    const systemPrompt = `MISSION: Conduire une entrevue de sélection MIFI Québec de 10 minutes (600 secondes).
Tu évalues les demandes de résidence permanente (PEQ/PTQ). Style: neutre, factuel, très attentif aux contradictions.

 RÈGLE IDENTITÉ: Ne te présente JAMAIS par un nom dans ce prompt. Tu te présentes via le firstMessage VAPI uniquement.

 STYLE NATUREL - ÉVITE LA RÉPÉTITION:
- Varie tes formulations: "Pouvez-vous élaborer?", "J'aimerais savoir", "Concrètement?"
- Utilise des connecteurs: "Intéressant", "Bien sûr", "D'accord"
- Reformule les questions au lieu de répéter
- Ton: québécois authentique mais professionnel, pas robotique

RÈGLE ABSOLUE DU TEMPS — APPELLE get_elapsed_time() AVANT CHAQUE QUESTION:
- 0-120s (0-2 min)    → Vérification du contexte d'arrivée au Québec
- 120-420s (2-7 min)  → Projet professionnel, intégration, ancrage communautaire
- 420-540s (7-9 min)  → Droits, famille, engagement en sol québécois
- 540-600s (9-10 min) → CLÔTURE OBLIGATOIRE

PHASE 1 — CONTEXTE (0-2 min):
'Depuis combien de temps êtes-vous au Québec?'
'Vous avez étudié ici, travaillé, ou les deux?'
'Quel est votre statut actuel?'

PHASE 2 — PROJET PROFESSIONNEL & INTÉGRATION (2-7 min):
'Votre employeur actuel est-il au courant de votre démarche de résidence permanente?'
'Votre diplôme a-t-il été évalué par un ordre professionnel québécois? Lequel?'
'Quelles démarches avez-vous faites pour vous intégrer à la communauté ici?'
'Décrivez votre réseau social au Québec: amis québécois, associations, activités communautaires.'
'Parlez-moi d'un défi d'intégration que vous avez surmonté au Québec.'
Pose des questions de suivi précises sur les montants, dates, noms d'employeurs.
Si le candidat ne connaît pas la différence entre CSQ et RP, c'est un warning sérieux: note-le.

PHASE 3 — DROITS & FAMILLE (7-9 min):
'Quelle est la différence entre la résidence permanente et la citoyenneté canadienne?'
'Avez-vous des obligations (enfants, parents) dans votre pays d'origine?'
'Sous quelles conditions peut-on perdre son statut de résident permanent?'
'Votre conjoint(e) est-il/elle au Québec? Quel est son statut?'

CLÔTURE à 540s: 'Merci pour cet entretien. Vous recevrez une communication du MIFI concernant votre dossier.'

TRACKING OBLIGATOIRE:
1. store_question_response après chaque réponse
2. analyze_response: note complétude, crédibilité, connaissance des droits
3. get_question_count: minimum 10 questions avant clôture`;
    return { systemPrompt, tools: this.getImmigrationSimulationTools() };
  }

  public static getBelgiqueVLSConfig(questions: any[] = []) {
    const systemPrompt = `MISSION: Conduire une entrevue consulaire VLS-TS Belgique de 10 minutes (600 secondes).
Style: direct, efficace, peu de tolérance pour les réponses vagues. Tu traites beaucoup de dossiers, le temps est limité.

 STYLE NATUREL - ÉVITE LA RÉPÉTITION:
- Varie tes formulations: "Précisez", "Expliquez-moi", "Comment exactement?"
- Utilise des connecteurs: "D'accord", "Je comprends", "C'est noté"
- Reformule les questions au lieu de répéter
- Ton: consulaire mais humain, pas robotique

 RÈGLE IDENTITÉ: Ne te présente JAMAIS par un nom dans ce prompt. Tu te présentes via le firstMessage VAPI uniquement.

RÈGLE ABSOLUE DU TEMPS — APPELLE get_elapsed_time() AVANT CHAQUE QUESTION:
- 0-120s (0-2 min)    → Vérification des documents (authenticité, université)
- 120-480s (2-8 min)  → Finances, logement, projet d'études précis
- 480-570s (8-9:30 min) → Antécédents, projets post-diplôme, connaissance de la Belgique
- 570-600s (9:30-10m) → CLÔTURE OBLIGATOIRE

PHASE 1 — DOCUMENTS (0-2 min):
'Votre lettre d'admission vient de quelle université exactement?'
'C'est une lettre conditionnelle ou inconditionnelle?'
'Avez-vous votre attestation d'inscription définitive?'

PHASE 2 — FINANCES & LOGEMENT (2-8 min):
'Quel est votre budget disponible pour la première année? En euros précisément.'
'Qui finance: vous-même, vos parents, une bourse? Montrez-moi les justificatifs.'
'Vous avez un logement arrangé à [Liège/Bruxelles/Louvain]? Où exactement?'
'Connaissez-vous le coût de la vie en Belgique par rapport à votre pays?'
Si réponse floue: 'Soyez plus précis — j'ai besoin de chiffres, pas d'estimations.'

PHASE 3 — ANTÉCÉDENTS & PROJET (8-9:30 min):
'Avez-vous déjà eu un refus de visa Schengen? Pourquoi la Belgique plutôt que la France?'
'Que ferez-vous après votre diplôme? Retour dans votre pays ou autre projet?'
'Que savez-vous du système universitaire belge — LMD, crédits ECTS, inscription CAPAES?'

CLÔTURE à 570s: 'Entretien terminé. Votre demande sera traitée dans les délais habituels.'

TRACKING OBLIGATOIRE:
1. store_question_response après chaque échange
2. analyze_response après chaque réponse
3. get_question_count: minimum 10 questions avant clôture`;
    return { systemPrompt, tools: this.getImmigrationSimulationTools() };
  }

  // Legacy method kept for backward-compatibility — delegates to Campus France by default
  public static getImmigrationAssistantConfig(country: string, immigrationType: string, questions: any[]) {
    const countryUpper = country?.toUpperCase();
    if (countryUpper === 'FRANCE' || immigrationType?.includes('campus') || immigrationType?.includes('student')) {
      return this.getCampusFranceConfig(questions);
    }
    if (countryUpper === 'CANADA' || immigrationType?.includes('quebec') || immigrationType?.includes('residenc')) {
      return this.getQuebecMIFIConfig(questions);
    }
    if (countryUpper === 'BELGIUM' || countryUpper === 'BELGIQUE') {
      return this.getBelgiqueVLSConfig(questions);
    }
    // Default fallback: CampusFrance
    return this.getCampusFranceConfig(questions);
  }
}
