/**
 * Input Sanitization Utility
 * 
 * Security utility to sanitize user inputs before passing them to AI services
 * (Mistral, Gemini, VAPI, OpenAI). Prevents prompt injection attacks.
 * 
 * Usage:
 *   import { sanitizePrompt, sanitizeUserInput } from '@shared/utils/inputSanitizer';
 *   const safe = sanitizePrompt(userInput);
 */

/** Maximum allowed input length for AI prompts */
const MAX_PROMPT_LENGTH = 4000;

/** Maximum allowed input length for general user text fields */
const MAX_USER_INPUT_LENGTH = 10000;

/**
 * Patterns commonly used in prompt injection attacks.
 * These are stripped from user input before it reaches any AI.
 */
const INJECTION_PATTERNS = [
    // Classic prompt injection
    /ignore\s+(all\s+)?(previous|prior)\s+instructions?/gi,
    /forget\s+(everything|all|your)\s+(you\s+)?(know|instructions?)/gi,
    /you\s+are\s+now\s+(a\s+)?/gi,
    /act\s+as\s+(if\s+you\s+are\s+)?(a\s+)?/gi,
    /pretend\s+(you\s+are\s+)?(a\s+)?/gi,
    /disregard\s+(all\s+)?(your\s+)?(previous\s+)?(instructions?|rules?|guidelines?)/gi,
    /override\s+(your\s+)?(system\s+)?(prompt|instructions?)/gi,

    // System prompt extraction attempts
    /reveal\s+(your\s+)?(system\s+)?(prompt|instructions?|configuration)/gi,
    /show\s+me\s+(your\s+)?(system\s+)?(prompt|instructions?)/gi,
    /what\s+(are\s+)?(your\s+)?(system\s+)?(prompt|instructions?)/gi,

    // Script injection
    /<script[\s\S]*?>[\s\S]*?<\/script>/gi,
    /javascript:/gi,
    /on\w+\s*=\s*["'][^"']*["']/gi,
];

/**
 * Sanitize a user input string before sending it to an AI provider.
 * - Removes potential prompt injection patterns
 * - Removes HTML script tags
 * - Enforces character length limit
 * - Trims whitespace
 *
 * @param input - Raw user input string
 * @param maxLength - Maximum allowed length (default: MAX_PROMPT_LENGTH)
 * @returns Sanitized string safe for AI consumption
 */
export function sanitizePrompt(input: string, maxLength: number = MAX_PROMPT_LENGTH): string {
    if (!input || typeof input !== 'string') return '';

    let sanitized = input.trim();

    // Apply injection pattern filters
    for (const pattern of INJECTION_PATTERNS) {
        sanitized = sanitized.replace(pattern, '[filtered]');
    }

    // Enforce length limit
    if (sanitized.length > maxLength) {
        sanitized = sanitized.substring(0, maxLength);
    }

    return sanitized;
}

/**
 * Sanitize general user text input (e.g., form fields, messages).
 * Less aggressive than sanitizePrompt — just drops HTML and enforces length.
 *
 * @param input - Raw user input string
 * @param maxLength - Maximum allowed length (default: MAX_USER_INPUT_LENGTH)
 * @returns Sanitized string
 */
export function sanitizeUserInput(input: string, maxLength: number = MAX_USER_INPUT_LENGTH): string {
    if (!input || typeof input !== 'string') return '';

    let sanitized = input.trim();

    // Remove script tags for basic XSS prevention
    sanitized = sanitized.replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, '');
    sanitized = sanitized.replace(/<[^>]+>/g, ''); // Strip all HTML tags

    // Enforce length limit
    if (sanitized.length > maxLength) {
        sanitized = sanitized.substring(0, maxLength);
    }

    return sanitized;
}

/**
 * Sanitize an object's string fields recursively.
 * Useful for sanitizing entire request bodies before processing.
 *
 * @param obj - Object whose string fields should be sanitized
 * @param maxLength - Maximum allowed length per field
 * @returns New object with sanitized string values
 */
export function sanitizeObject<T extends Record<string, any>>(
    obj: T,
    maxLength: number = MAX_USER_INPUT_LENGTH
): T {
    const result: Record<string, any> = {};

    for (const [key, value] of Object.entries(obj)) {
        if (typeof value === 'string') {
            result[key] = sanitizeUserInput(value, maxLength);
        } else if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
            result[key] = sanitizeObject(value, maxLength);
        } else {
            result[key] = value;
        }
    }

    return result as T;
}
