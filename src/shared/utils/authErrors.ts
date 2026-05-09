/**
 * Centralized bilingual authentication error messages.
 * All auth-related error strings must come from here — never inline.
 *
 * Usage:
 *   import { getAuthError, AuthLang } from '@shared/utils/authErrors';
 *   const lang = detectLang(req); // 'fr' | 'en'
 *   throw new AuthenticationError(getAuthError('INVALID_CREDENTIALS', lang));
 */

export type AuthLang = 'fr' | 'en';

export const AUTH_ERROR_CODES = {
    // Login / general auth
    INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
    ACCOUNT_SUSPENDED: 'ACCOUNT_SUSPENDED',
    ACCOUNT_INACTIVE: 'ACCOUNT_INACTIVE',
    // Token
    TOKEN_REQUIRED: 'TOKEN_REQUIRED',
    TOKEN_EXPIRED: 'TOKEN_EXPIRED',
    TOKEN_INVALID: 'TOKEN_INVALID',
    TOKEN_REVOKED: 'TOKEN_REVOKED',
    // Session
    SESSION_LIMIT_EXCEEDED: 'SESSION_LIMIT_EXCEEDED',
    SESSION_EXPIRED_INACTIVITY: 'SESSION_EXPIRED_INACTIVITY',
    // Google OAuth
    GOOGLE_AUTH_FAILED: 'GOOGLE_AUTH_FAILED',
    GOOGLE_ROLE_MISMATCH: 'GOOGLE_ROLE_MISMATCH',
    // Password reset
    RESET_CODE_INVALID: 'RESET_CODE_INVALID',
    RESET_CODE_EXPIRED: 'RESET_CODE_EXPIRED',
    RESET_TOO_MANY_ATTEMPTS: 'RESET_TOO_MANY_ATTEMPTS',
    RESET_WAIT_60S: 'RESET_WAIT_60S',
    SOCIAL_ACCOUNT_NO_PASSWORD: 'SOCIAL_ACCOUNT_NO_PASSWORD',
    // Server
    AUTH_SERVER_ERROR: 'AUTH_SERVER_ERROR',
} as const;

export type AuthErrorCode = keyof typeof AUTH_ERROR_CODES;

const messages: Record<AuthErrorCode, Record<AuthLang, string>> = {
    INVALID_CREDENTIALS: {
        fr: 'Email ou mot de passe incorrect.',
        en: 'Incorrect email or password.'
    },
    ACCOUNT_SUSPENDED: {
        fr: 'Votre compte est suspendu. Contactez le support pour plus d\'informations.',
        en: 'Your account has been suspended. Please contact support.'
    },
    ACCOUNT_INACTIVE: {
        fr: 'Votre compte est inactif. Contactez le support.',
        en: 'Your account is inactive. Please contact support.'
    },
    TOKEN_REQUIRED: {
        fr: 'Authentification requise. Veuillez vous connecter.',
        en: 'Authentication required. Please log in.'
    },
    TOKEN_EXPIRED: {
        fr: 'Votre session a expiré. Veuillez vous reconnecter.',
        en: 'Your session has expired. Please log in again.'
    },
    TOKEN_INVALID: {
        fr: 'Token d\'authentification invalide. Veuillez vous reconnecter.',
        en: 'Invalid authentication token. Please log in again.'
    },
    TOKEN_REVOKED: {
        fr: 'Votre session a été révoquée. Veuillez vous reconnecter.',
        en: 'Your session has been revoked. Please log in again.'
    },
    SESSION_LIMIT_EXCEEDED: {
        fr: 'Nombre maximum d\'appareils atteint pour votre abonnement. Déconnectez-vous d\'un appareil existant ou mettez à niveau votre abonnement.',
        en: 'Maximum number of devices reached for your subscription. Please disconnect an existing device or upgrade your plan.'
    },
    SESSION_EXPIRED_INACTIVITY: {
        fr: 'Votre session a expiré après 30 minutes d\'inactivité. Veuillez vous reconnecter.',
        en: 'Your session expired after 30 minutes of inactivity. Please log in again.'
    },
    GOOGLE_AUTH_FAILED: {
        fr: 'La connexion avec Google a échoué. Veuillez réessayer.',
        en: 'Google sign-in failed. Please try again.'
    },
    GOOGLE_ROLE_MISMATCH: {
        fr: 'La connexion Google est réservée aux étudiants.',
        en: 'Google sign-in is only available for student accounts.'
    },
    RESET_CODE_INVALID: {
        fr: 'Code de réinitialisation invalide ou expiré.',
        en: 'Invalid or expired reset code.'
    },
    RESET_CODE_EXPIRED: {
        fr: 'Le code de réinitialisation a expiré. Demandez-en un nouveau.',
        en: 'The reset code has expired. Please request a new one.'
    },
    RESET_TOO_MANY_ATTEMPTS: {
        fr: 'Trop de tentatives. Demandez un nouveau code.',
        en: 'Too many failed attempts. Please request a new code.'
    },
    RESET_WAIT_60S: {
        fr: 'Veuillez patienter 60 secondes avant de demander un nouveau code.',
        en: 'Please wait 60 seconds before requesting a new code.'
    },
    SOCIAL_ACCOUNT_NO_PASSWORD: {
        fr: 'Ce compte utilise la connexion Google. Utilisez "Se connecter avec Google".',
        en: 'This account uses Google sign-in. Please use "Sign in with Google".'
    },
    AUTH_SERVER_ERROR: {
        fr: 'Erreur serveur lors de l\'authentification. Réessayez dans quelques instants.',
        en: 'Server error during authentication. Please try again shortly.'
    },
};

/**
 * Get a bilingual auth error message.
 * Defaults to French if lang is not specified or not supported.
 */
export function getAuthError(code: AuthErrorCode, lang: AuthLang = 'fr'): string {
    const msg = messages[code];
    if (!msg) return messages.AUTH_SERVER_ERROR[lang] ?? messages.AUTH_SERVER_ERROR.fr;
    return msg[lang] ?? msg.fr;
}

/**
 * Detect language from Express request Accept-Language header.
 * Returns 'en' if header starts with 'en', otherwise defaults to 'fr'.
 */
export function detectLang(acceptLanguage?: string, xLang?: string): AuthLang {
    if (xLang === 'en' || xLang === 'fr') return xLang;
    if (!acceptLanguage) return 'fr';
    const primary = acceptLanguage.split(',')[0]?.trim().toLowerCase() ?? '';
    return primary.startsWith('en') ? 'en' : 'fr';
}

