import type { DynamicModule } from '@nestjs/common';

/**
 * Whether this process also runs the UBS services it needs, instead of using
 * separate UBS processes. Off by default: with a separate UBS on the same
 * Engine5 both would answer the same messages.
 */
export function isAllInOne(): boolean {
    return process.env.POSTRAL_ALL_IN_ONE === 'true';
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
