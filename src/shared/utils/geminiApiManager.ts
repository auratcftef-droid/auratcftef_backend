// NOTE: dotenv is already loaded by server.ts with the correct env file
// Do NOT call dotenv.config() here - it would overwrite the loaded values

const { GoogleGenerativeAI } = require('@google/generative-ai');

interface FallbackConversationResponse {
  response: string;
  analysis: {
    grammar: { score: number; errors: string[] };
    pronunciation: { score: number; feedback: string[] };
    fluency: { score: number; pace: string };
  };
  suggestions: string[];
}

interface KeyUsageEntry {
  keyIndex: number;
  usage: string;
  available: boolean;
  hoursUntilReset: string;
}

class GeminiApiManager {
  private apiKeys: string[];
  private currentKeyIndex: number;
  private keyUsageCount: Map<number, number>;
  private keyLastReset: Map<number, Date>;
  private maxRequestsPerKey: number;

  constructor() {
    this.apiKeys = [
      process.env.GEMINI_API_KEY,
      process.env.GEMINI_API_KEY_2,
      process.env.GEMINI_API_KEY_3,
      process.env.GEMINI_API_KEY_4,
    ].filter(
      (key): key is string =>
        !!key &&
        key !== 'your-second-api-key-here' &&
        key !== 'your-third-api-key-here' &&
        key !== 'your-fourth-api-key-here'
    );

    this.currentKeyIndex = 0;
    this.keyUsageCount = new Map();
    this.keyLastReset = new Map();
    this.maxRequestsPerKey = 45;

    this.apiKeys.forEach((_key, index) => {
      this.keyUsageCount.set(index, 0);
      this.keyLastReset.set(index, new Date());
    });

    console.log(`🔑 Gemini API Manager initialized with ${this.apiKeys.length} API keys`);
  }

  getClient() {
    const availableKeyIndex = this.getAvailableKeyIndex();
    if (availableKeyIndex === -1) {
      throw new Error('All API keys have exceeded their daily quota. Please wait for reset or add more keys.');
    }
    this.currentKeyIndex = availableKeyIndex;
    const apiKey = this.apiKeys[this.currentKeyIndex];
    return new GoogleGenerativeAI(apiKey);
  }

  getAvailableKeyIndex(): number {
    const now = new Date();
    this.apiKeys.forEach((_key, index) => {
      const lastReset = this.keyLastReset.get(index) as Date;
      const hoursSinceReset = (now.getTime() - lastReset.getTime()) / (1000 * 60 * 60);
      if (hoursSinceReset >= 24) {
        this.keyUsageCount.set(index, 0);
        this.keyLastReset.set(index, now);
        console.log(`🔄 API key ${index + 1} quota reset`);
      }
    });

    for (let i = 0; i < this.apiKeys.length; i++) {
      const usage = this.keyUsageCount.get(i) as number;
      if (usage < this.maxRequestsPerKey) {
        return i;
      }
    }
    return -1;
  }

  async makeRequest<T>(requestFunction: (model: any) => Promise<T>, maxRetries = 3): Promise<T> {
    let lastError: any = null;
    for (let attempt = 0; attempt < maxRetries; attempt++) {
      try {
        const client = this.getClient();
        const model = client.getGenerativeModel({
          model: 'gemini-pro-latest',
          generationConfig: { maxOutputTokens: 2048, temperature: 0.7 },
        });

        const result = await Promise.race([
          requestFunction(model),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('Request timeout')), 30000)
          ),
        ]);

        const currentUsage = this.keyUsageCount.get(this.currentKeyIndex) as number;
        this.keyUsageCount.set(this.currentKeyIndex, currentUsage + 1);
        console.log(`✅ API request successful (Key ${this.currentKeyIndex + 1}, Usage: ${currentUsage + 1}/${this.maxRequestsPerKey})`);
        return result;
      } catch (error: any) {
        lastError = error;
        console.error(`❌ Gemini API Error (Attempt ${attempt + 1}/${maxRetries}):`, {
          status: error.status,
          statusCode: error.statusCode,
          code: error.code,
          message: error.message,
          keyIndex: this.currentKeyIndex + 1,
          totalKeys: this.apiKeys.length,
        });

        if (error.status === 429 || error.statusCode === 429 || error.code === 429) {
          console.log(`⚠️ Quota exceeded for API key ${this.currentKeyIndex + 1}, trying next key...`);
          this.keyUsageCount.set(this.currentKeyIndex, this.maxRequestsPerKey);
          const nextKeyIndex = this.getAvailableKeyIndex();
          if (nextKeyIndex === -1) {
            console.log('🚨 All API keys exhausted');
            throw new Error('QUOTA_EXCEEDED: All API keys have exceeded their quota.');
          }
          continue;
        } else if (error.status === 400 || error.statusCode === 400) {
          throw new Error(`AUTH_ERROR: Invalid API key or request format: ${error.message}`);
        } else if (error.status === 403 || error.statusCode === 403) {
          throw new Error(`AUTH_ERROR: API key does not have required permissions: ${error.message}`);
        } else {
          if (attempt < maxRetries - 1) continue;
          break;
        }
      }
    }
    throw lastError;
  }

  async generateContent<T>(requestFunction: (model: any) => Promise<T>, maxRetries = 3): Promise<T> {
    return this.makeRequest(requestFunction, maxRetries);
  }

  async generateConversationResponse(
    session: { history: Array<{ role: string; content: string }>; level: string; topic?: string; startedAt?: Date },
    userInput: string
  ): Promise<FallbackConversationResponse | null> {
    try {
      return await this.makeRequest(async (model) => {
        const conversationHistory = session.history
          .slice(-6)
          .map(msg => `${msg.role === 'user' ? 'Étudiant' : 'Professeur'}: ${msg.content}`)
          .join('\n');

        const prompt = `
        Tu es un professeur de français expérimenté qui fait une conversation en temps réel avec un étudiant de niveau ${session.level}.
        ${session.topic ? `Le sujet de conversation est: ${session.topic}` : ''}

        HISTORIQUE:
        ${conversationHistory}

        NOUVEAU MESSAGE: "${userInput}"

        Réponds en JSON:
        {
          "response": "Ta réponse conversationnelle (100-150 mots)",
          "analysis": {
            "grammar": {"score": 85, "errors": []},
            "pronunciation": {"score": 80, "feedback": ["Bonne articulation"]},
            "fluency": {"score": 78, "pace": "naturel"}
          },
          "suggestions": ["suggestion 1", "suggestion 2", "suggestion 3"]
        }

        Sois encourageant, corrige gentiment, pose une question de suivi.
        Réponds UNIQUEMENT avec le JSON valide.
        `;

        const result = await model.generateContent(prompt);
        const response = await result.response;
        const text = response.text();
        try {
          const jsonMatch = text.match(/\{[\s\S]*\}/);
          return jsonMatch ? JSON.parse(jsonMatch[0]) : null;
        } catch {
          return null;
        }
      });
    } catch (error) {
      console.error('Failed to generate conversation response:', error);
      return this.getFallbackConversationResponse(session.level);
    }
  }

  async generateConversationSummary(session: {
    history: Array<{ role: string; content: string }>;
    level: string;
    startedAt: Date;
  }) {
    const duration = Math.round((Date.now() - session.startedAt.getTime()) / 1000 / 60);
    const messageCount = session.history.filter(msg => msg.role === 'user').length;

    try {
      return await this.makeRequest(async (model) => {
        const conversationText = session.history
          .map(msg => `${msg.role === 'user' ? 'Étudiant' : 'Professeur'}: ${msg.content}`)
          .join('\n');

        const prompt = `
        Analyse cette conversation en français:
        ${conversationText}
        Niveau: ${session.level}, Durée: ${duration} min, Messages: ${messageCount}
        Réponds en JSON:
        {
          "summary": "Résumé en 2-3 phrases",
          "overallScore": 85,
          "recommendations": ["recommandation 1", "recommandation 2"]
        }
        `;

        const result = await model.generateContent(prompt);
        const response = await result.response;
        const text = response.text();
        const jsonMatch = text.match(/\{[\s\S]*\}/);
        const summaryData = jsonMatch ? JSON.parse(jsonMatch[0]) : null;
        return { ...summaryData, duration, messageCount };
      });
    } catch (error) {
      console.error('Failed to generate conversation summary:', error);
      return {
        summary: "Conversation terminée avec succès !",
        duration,
        messageCount,
        overallScore: 80,
        recommendations: ["Continuez à pratiquer régulièrement", "Enrichissez votre vocabulaire"],
      };
    }
  }

  getFallbackConversationResponse(level: string): FallbackConversationResponse {
    const fallbackResponses: Record<string, string[]> = {
      A1: ['Très bien ! Continuez à parler. Comment vous appelez-vous ?', "C'est bien ! Parlez-moi de votre famille.", "Excellent ! Que faites-vous aujourd'hui ?"],
      A2: ['Intéressant ! Pouvez-vous me dire plus ?', 'Très bien ! Racontez-moi votre journée.', "C'est formidable ! Quels sont vos hobbies ?"],
      B1: ["Très intéressant ! Développez votre idée, s'il vous plaît.", 'Excellent point ! Que pensez-vous de cette situation ?', "C'est une bonne observation ! Continuez votre récit."],
      B2: ['Votre point de vue est très pertinent ! Pouvez-vous l\'argumenter ?', 'Excellente analyse ! Comment pourriez-vous approfondir cette réflexion ?', "C'est une perspective intéressante ! Quels sont les enjeux selon vous ?"],
      C1: ['Votre argumentation est solide ! Quelles nuances pourriez-vous apporter ?', 'Analyse très fine ! Comment cette situation évolue-t-elle dans votre contexte ?', 'Réflexion approfondie ! Quelles implications voyez-vous ?'],
      C2: ["Votre maîtrise linguistique est remarquable ! Explorons les subtilités de cette question.", 'Analyse très sophistiquée ! Comment articuleriez-vous cette problématique ?', "Excellente finesse d'expression ! Quelles sont vos conclusions ?"],
    };
    const responses = fallbackResponses[level] || fallbackResponses['B1'];
    const randomResponse = responses[Math.floor(Math.random() * responses.length)];
    return {
      response: randomResponse,
      analysis: {
        grammar: { score: 75, errors: [] },
        pronunciation: { score: 80, feedback: ['Continuez vos efforts'] },
        fluency: { score: 78, pace: 'naturel' },
      },
      suggestions: ['Continuez à pratiquer', 'Enrichissez votre vocabulaire', 'Travaillez la fluidité'],
    };
  }

  getUsageStatus(): KeyUsageEntry[] {
    const status: KeyUsageEntry[] = [];
    this.apiKeys.forEach((_key, index) => {
      const usage = this.keyUsageCount.get(index) as number;
      const lastReset = this.keyLastReset.get(index) as Date;
      const hoursUntilReset = 24 - ((new Date().getTime() - lastReset.getTime()) / (1000 * 60 * 60));
      status.push({
        keyIndex: index + 1,
        usage: `${usage}/${this.maxRequestsPerKey}`,
        available: usage < this.maxRequestsPerKey,
        hoursUntilReset: Math.max(0, hoursUntilReset).toFixed(1),
      });
    });
    return status;
  }

  resetAllUsage(): void {
    const now = new Date();
    this.apiKeys.forEach((_key, index) => {
      this.keyUsageCount.set(index, 0);
      this.keyLastReset.set(index, now);
    });
    console.log('🔄 All API key usage reset');
  }
}

const geminiApiManager = new GeminiApiManager();
export default geminiApiManager;
export { GeminiApiManager };
