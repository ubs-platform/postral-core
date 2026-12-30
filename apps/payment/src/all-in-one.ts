import { Logger, type DynamicModule } from '@nestjs/common';

/**
 * Whether this process also runs the UBS services it needs, instead of using
 * separate UBS processes. Off by default: with a separate UBS on the same
 * Engine5 both would answer the same messages.
 */
export function isAllInOne(env: NodeJS.ProcessEnv = process.env): boolean {
    return env.POSTRAL_ALL_IN_ONE === 'true';
}

/**
 * The UBS services, or nothing. They are loaded only when needed, and only
 * after `UBS_DB_DRIVER` is set: they read it while being imported. They share
 * the connection of Postral, so another value would never work.
 */
export function ubsServices(): Promise<DynamicModule>[] {
    if (!isAllInOne()) return [];
    process.env.UBS_DB_DRIVER = process.env.POSTRAL_DB_DRIVER || 'mariadb';
    return [
        import('./ubs-services.module').then((m) => ({
            module: m.UbsServicesModule,
        })),
    ];
}

/**
 * Whether the All In One also runs the iyzico channel. The channel throws
 * without its settings and in production, as it supports only the sandbox.
 * That must not keep everything else from starting.
 */
export function usesIyzico(env: NodeJS.ProcessEnv = process.env): boolean {
    return (
        isAllInOne(env) &&
        !!env.IYZIPAY_API_KEY &&
        env.NODE_ENV !== 'production'
    );
}

/** The iyzico channel, or nothing. Loaded only when needed. */
export function iyzicoServices(): Promise<DynamicModule>[] {
    if (!usesIyzico()) {
        if (isAllInOne() && process.env.IYZIPAY_API_KEY) {
            Logger.warn(
                'The iyzico channel is off: it supports only the sandbox, which is not used in production',
                'AllInOne',
            );
        }
        return [];
    }
    return [
        import('@tk-postral/integration-iyzico-webservice').then((m) => ({
            module: m.IntegrationIyzicoWebserviceModule,
        })),
    ];
}
