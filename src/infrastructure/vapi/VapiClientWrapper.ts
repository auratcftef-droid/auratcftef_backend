import axios, { AxiosInstance, AxiosRequestConfig, AxiosResponse, AxiosError } from 'axios';
import { logger } from '@shared/utils/logger';

export interface VapiClientConfig {
    apiKey: string;
    baseUrl: string;
    maxRetries?: number;
    baseDelayMs?: number;
}

/**
 * A robust wrapper around Axios for Vapi API interactions.
 * Features automatic retries with exponential backoff for rate limits and transient errors.
 */
export class VapiClientWrapper {
    private client: AxiosInstance;
    private maxRetries: number;
    private baseDelayMs: number;

    constructor(config?: VapiClientConfig) {
        const apiKey = config?.apiKey || process.env.VAPI_API_KEY || '';
        const baseUrl = config?.baseUrl || process.env.VAPI_BASE_URL || 'https://api.vapi.ai';

        this.maxRetries = config?.maxRetries || 3;
        this.baseDelayMs = config?.baseDelayMs || 1000;

        this.client = axios.create({
            baseURL: baseUrl,
            headers: {
                'Authorization': `Bearer ${apiKey}`,
                'Content-Type': 'application/json'
            },
            timeout: 30000
        });
    }

    /**
     * Execute a GET request with automatic retries
     */
    async get<T = any>(url: string, config?: AxiosRequestConfig): Promise<AxiosResponse<T>> {
        return this.executeWithRetry(() => this.client.get<T>(url, config), `GET ${url}`);
    }

    /**
     * Execute a POST request with automatic retries
     */
    async post<T = any>(url: string, data?: any, config?: AxiosRequestConfig): Promise<AxiosResponse<T>> {
        return this.executeWithRetry(() => this.client.post<T>(url, data, config), `POST ${url}`);
    }

    /**
     * Execute a PUT request with automatic retries
     */
    async put<T = any>(url: string, data?: any, config?: AxiosRequestConfig): Promise<AxiosResponse<T>> {
        return this.executeWithRetry(() => this.client.put<T>(url, data, config), `PUT ${url}`);
    }

    /**
     * Execute a PATCH request with automatic retries
     */
    async patch<T = any>(url: string, data?: any, config?: AxiosRequestConfig): Promise<AxiosResponse<T>> {
        return this.executeWithRetry(() => this.client.patch<T>(url, data, config), `PATCH ${url}`);
    }

    /**
     * Execute a DELETE request with automatic retries
     */
    async delete<T = any>(url: string, config?: AxiosRequestConfig): Promise<AxiosResponse<T>> {
        return this.executeWithRetry(() => this.client.delete<T>(url, config), `DELETE ${url}`);
    }

    private async executeWithRetry<T>(requestFn: () => Promise<AxiosResponse<T>>, operationName: string): Promise<AxiosResponse<T>> {
        let lastError: Error | null = null;

        for (let attempt = 1; attempt <= this.maxRetries + 1; attempt++) {
            try {
                return await requestFn();
            } catch (error) {
                lastError = error as Error;
                const isAxiosError = axios.isAxiosError(error);

                // Don't retry if it's not the last attempt
                if (attempt <= this.maxRetries) {
                    let shouldRetry = false;
                    let delayMs = this.baseDelayMs * Math.pow(2, attempt - 1); // Exponential backoff

                    if (isAxiosError) {
                        const status = error.response?.status;

                        // Retry on Rate Limits (429) or Server Errors (5xx)
                        if (status === 429 || (status && status >= 500 && status < 600)) {
                            shouldRetry = true;

                            // Respect Retry-After header if present
                            const retryAfter = error.response?.headers['retry-after'];
                            if (retryAfter) {
                                delayMs = parseInt(retryAfter, 10) * 1000 || delayMs;
                            }
                        } else if (error.code === 'ECONNABORTED' || error.message.includes('timeout')) {
                            // Retry on timeouts
                            shouldRetry = true;
                        } else if (!error.response) {
                            // Retry on network errors (no response)
                            shouldRetry = true;
                        }
                    } else {
                        // Unexpected errors might be generic network errors, retry them cautiously
                        shouldRetry = true;
                    }

                    if (shouldRetry) {
                        logger.warn(`[VapiClient] Request failed: ${operationName}. Retrying attempt ${attempt}/${this.maxRetries} after ${delayMs}ms...`, {
                            error: isAxiosError ? error.message : String(error)
                        });
                        await this.sleep(delayMs);
                        continue;
                    }
                }

                // If we reach here, we either ran out of retries or it's a non-retryable error (like 400 Bad Request)
                this.logError(operationName, error, attempt);
                throw error;
            }
        }

        throw lastError; // Should technically never reach here due to the loop condition
    }

    private logError(operationName: string, error: any, attempt: number) {
        if (axios.isAxiosError(error)) {
            logger.error(`[VapiClient] Final failure for ${operationName} after ${attempt} attempts`, {
                status: error.response?.status,
                data: error.response?.data,
                message: error.message
            });
        } else {
            logger.error(`[VapiClient] Final failure for ${operationName} after ${attempt} attempts`, {
                error: String(error)
            });
        }
    }

    private sleep(ms: number): Promise<void> {
        return new Promise(resolve => setTimeout(resolve, ms));
    }
}
