import { logger } from '@shared/utils/logger';
import path from 'path';
import fs from 'fs';

export class VapiAssistantManager {
    private static assistantCache: Map<string, { assistantId: string; expiresAt: number }> = new Map();
    private static readonly ASSISTANT_CACHE_TTL = 30 * 60 * 1000; // 30 minutes
    private static readonly ASSISTANT_CACHE_FILE = path.join(process.cwd(), '.cache', 'vapi-assistants.json');

    static {
        this.loadCacheFromDisk();
    }

    /**
     * Retrieves a cached Assistant ID for a specific voice.
     * This solves the "Slow Start" issue by preventing unnecessary POST requests 
     * to the VAPI API for every single call.
     */
    public static getCachedAssistantId(voiceId: string): string | null {
        const entry = this.assistantCache.get(voiceId);
        if (!entry) return null;

        if (Date.now() > entry.expiresAt) {
            this.assistantCache.delete(voiceId);
            return null;
        }

        return entry.assistantId;
    }

    public static setCachedAssistantId(voiceId: string, assistantId: string) {
        this.assistantCache.set(voiceId, {
            assistantId,
            expiresAt: Date.now() + this.ASSISTANT_CACHE_TTL
        });
        this.persistCacheToDisk();
    }

    /**
     * For extreme scaling (2000+ users), we should use pre-configured template assistants.
     * This method returns the base Assistant ID configured in the .env,
     * avoiding the need to create one via API at all if it's already set up.
     */
    public static getTemplateAssistantId(voiceId: string): string | undefined {
        const envKey = `VAPI_ASSISTANT_ID_${voiceId.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;
        return process.env[envKey];
    }

    private static loadCacheFromDisk() {
        try {
            if (fs.existsSync(this.ASSISTANT_CACHE_FILE)) {
                const data = JSON.parse(fs.readFileSync(this.ASSISTANT_CACHE_FILE, 'utf-8'));
                Object.entries(data).forEach(([key, val]: [string, any]) => {
                    this.assistantCache.set(key, val);
                });
                logger.info(`[VapiAssistantManager] Loaded ${this.assistantCache.size} assistants from disk cache.`);
            }
        } catch (error) {
            logger.error('[VapiAssistantManager] Failed to load cache from disk', error);
        }
    }

    private static persistCacheToDisk() {
        try {
            const cacheDir = path.dirname(this.ASSISTANT_CACHE_FILE);
            if (!fs.existsSync(cacheDir)) {
                fs.mkdirSync(cacheDir, { recursive: true });
            }
            const data = Object.fromEntries(this.assistantCache.entries());
            fs.writeFileSync(this.ASSISTANT_CACHE_FILE, JSON.stringify(data), 'utf-8');
        } catch (error) {
            logger.error('[VapiAssistantManager] Failed to persist cache to disk', error);
        }
    }
}
