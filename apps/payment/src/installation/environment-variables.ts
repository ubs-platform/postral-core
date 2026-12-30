import type { EnvironmentVariableType } from '@tk-postral/payment-common';

/**
 * The variables an admin can change from the browser. Everything else is
 * changed in the file by hand, on purpose:
 * - arbitrary names such as `NODE_OPTIONS` would allow running code,
 * - `PORT` and `POSTRAL_ALL_IN_ONE` would cut off this page without an error,
 * - `POSTRAL_SENSITIVE_DATA_ENCRYPTION_*` would make encrypted data unusable.
 */
export const EDITABLE_VARIABLES: Record<string, EnvironmentVariableType> = {
    POSTRAL_DB_HOST: 'text',
    POSTRAL_DB_PORT: 'number',
    POSTRAL_DB_USER: 'text',
    POSTRAL_DB_PASSWORD: 'secret',
    POSTRAL_DB_NAME: 'text',
    E5_HOST: 'text',
    E5_PORT: 'number',
    E5_AUTH_SECRET: 'secret',
    E5_TLS_ENABLED: 'boolean',
    E5_CA_PATH: 'text',
    E5_CERT_PATH: 'text',
    E5_KEY_PATH: 'text',
    UNOTIFY_MAIL_SERVER_HOST: 'text',
    UNOTIFY_MAIL_SERVER_PORT: 'number',
    UNOTIFY_MAIL_SERVER_UNAME: 'text',
    UNOTIFY_MAIL_SERVER_PW: 'secret',
    UNOTIFY_MAIL_FROM: 'text',
    UNOTIFY_DEFAULT_LANGUAGE: 'text',
    U_USERS_PW_RESET_URL: 'text',
    U_USERS_REGISTERED_USER_VALIDATING_URL: 'text',
    POSTRAL_PUBLIC_API_PATH: 'text',
    PAYMENT_EXPIRE_MS: 'number',
    POSTRAL_ENABLE_ARCHIVE: 'boolean',
    NX_SECRET_JWT: 'secret',
};

/** Returns what is wrong with a value, if anything. */
export function invalidValue(
    type: EnvironmentVariableType,
    value: unknown,
): string | undefined {
    if (typeof value !== 'string') return 'must be a text';
    if (value.length > 2000) return 'is too long';
    if (/[\r\n\0]/.test(value)) return 'must be a single line';
    if (type === 'number' && !/^\d{1,15}$/.test(value)) {
        return 'must be a whole number';
    }
    if (type === 'boolean' && value !== 'true' && value !== 'false') {
        return 'must be true or false';
    }
    return undefined;
}
