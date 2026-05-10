// NOTE: dotenv is already loaded by server.ts with the correct env file (.env.local / .env.production)
// Do NOT call dotenv.config() here - it would overwrite the loaded values with .env defaults

const { Mistral } = require('@mistralai/mistralai');

interface GenerateOptions {
  model?: string;
  systemPrompt?: string;
  maxTokens?: number;
  temperature?: number;
}

interface KeyUsageStatus {
  keyIndex: number;
  usage: number;
  maxUsage: number;
  available: boolean;
  hoursUntilReset: number;
  lastReset: string;
}

class MistralApiManager {
  private apiKeys: string[];
  private defaultModel: string;
  private currentKeyIndex: number;
  private keyUsageCount: Map<number, number>;
  private keyLastReset: Map<number, Date>;
  private maxRequestsPerKey: number;

  constructor() {
    this.apiKeys = [
      process.env.MISTRAL_API_KEY,
      process.env.MISTRAL_API_KEY_2,
    ].filter((key): key is string => {
      return !!key && key.trim().length > 0;
    });

    this.defaultModel = process.env.MISTRAL_MODEL || 'mistral-small-latest';
    this.currentKeyIndex = 0;
    this.keyUsageCount = new Map();
    this.keyLastReset = new Map();
    this.maxRequestsPerKey = 1000;

    this.apiKeys.forEach((_key, index) => {
      this.keyUsageCount.set(index, 0);
      this.keyLastReset.set(index, new Date());
    });

    console.log(`🔑 Mistral AI Manager initialized with ${this.apiKeys.length} API keys`);
    console.log(`🤖 Default Model: ${this.defaultModel}`);
  }

  getClient() {
    const availableKeyIndex = this.getAvailableKeyIndex();
    if (availableKeyIndex === -1) {
      throw new Error('All API keys have exceeded their daily quota. Please wait for reset or add more keys.');
    }
    this.currentKeyIndex = availableKeyIndex;
    const apiKey = this.apiKeys[this.currentKeyIndex];
    return new Mistral({ apiKey });
  }

  getAvailableKeyIndex(): number {
    const now = new Date();
    for (let i = 0; i < this.apiKeys.length; i++) {
      const lastReset = this.keyLastReset.get(i) as Date;
      const usageCount = this.keyUsageCount.get(i) as number;
      if (now.getTime() - lastReset.getTime() >= 24 * 60 * 60 * 1000) {
        this.keyUsageCount.set(i, 0);
        this.keyLastReset.set(i, now);
      }
      if (usageCount < this.maxRequestsPerKey) {
        return i;
      }
    }
    return -1;
  }

  async makeRequest<T>(requestFunction: (client: any) => Promise<T>, maxRetries = 3): Promise<T> {
    let lastError: any = null;
    for (let attempt = 0; attempt < maxRetries; attempt++) {
      try {
        const client = this.getClient();
        const result = await Promise.race([
          requestFunction(client),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('Request timeout')), 30000)
          ),
        ]);
        const currentUsage = this.keyUsageCount.get(this.currentKeyIndex) as number;
        this.keyUsageCount.set(this.currentKeyIndex, currentUsage + 1);
        console.log(`✅ Mistral AI request successful`);
        return result;
      } catch (error: any) {
        lastError = error;
        if (error.status === 429 || error.message?.includes('quota') || error.message?.includes('rate limit')) {
          this.keyUsageCount.set(this.currentKeyIndex, this.maxRequestsPerKey);
          const nextKeyIndex = this.getAvailableKeyIndex();
          if (nextKeyIndex === -1) {
            throw new Error('All API keys have exceeded their quota. Please wait for reset.');
          }
          this.currentKeyIndex = nextKeyIndex;
          continue;
        }
        if (attempt < maxRetries - 1) {
          const delay = Math.pow(2, attempt) * 1000;
          await new Promise(resolve => setTimeout(resolve, delay));
          continue;
        }
      }
    }
    throw lastError || new Error('Request failed after all retries');
  }

  async generateContent(prompt: string, options: GenerateOptions = {}): Promise<string> {
    return this.makeRequest(async (client) => {
      const model = options.model || this.defaultModel;
      const messages: Array<{ role: string; content: string }> = [
        { role: 'user', content: prompt },
      ];
      if (options.systemPrompt) {
        messages.unshift({ role: 'system', content: options.systemPrompt });
      }
      const response = await client.chat.complete({
        model,
        messages,
        maxTokens: options.maxTokens || 200,
        temperature: options.temperature || 0.7,
      });
      return response.choices[0]?.message?.content || '';
    });
  }

  getUsageStatus(): KeyUsageStatus[] {
    return this.apiKeys.map((_key, index) => {
      const usage = this.keyUsageCount.get(index) || 0;
      const lastReset = this.keyLastReset.get(index) as Date;
      const hoursUntilReset = 24 - ((new Date().getTime() - lastReset.getTime()) / (1000 * 60 * 60));
      return {
        keyIndex: index + 1,
        usage,
        maxUsage: this.maxRequestsPerKey,
        available: usage < this.maxRequestsPerKey,
        hoursUntilReset: Math.max(0, hoursUntilReset),
        lastReset: lastReset.toISOString(),
      };
    });
  }
}

const mistralApiManager = new MistralApiManager();
export default mistralApiManager;
export { MistralApiManager };
