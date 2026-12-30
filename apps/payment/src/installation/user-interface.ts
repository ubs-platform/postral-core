import fastifyStatic from '@fastify/static';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { existsSync } from 'fs';
import type { IncomingMessage } from 'http';
import { dirname, join, resolve } from 'path';

/**
 * The built user interface of an installed application: `POSTRAL_UI_DIRECTORY`,
 * or `public` beside the started file. Undefined without one, as in Docker and
 * in development, where a proxy serves it.
 */
export function findUserInterface(
    env: NodeJS.ProcessEnv = process.env,
    startedFile: string = process.argv[1],
): string | undefined {
    const configured = env.POSTRAL_UI_DIRECTORY;
    const path = configured
        ? resolve(configured)
        : join(dirname(resolve(startedFile)), 'public');
    if (existsSync(join(path, 'index.html'))) return path;
    if (configured) {
        throw new Error(`POSTRAL_UI_DIRECTORY has no index.html: ${path}`);
    }
    return undefined;
}

/** The addresses the browser uses, which a proxy translates otherwise. */
const PREFIXES: [RegExp, string][] = [
    [/^\/service\/(payment|cscd)(?=\/api\/)/, ''],
    [/^\/api\/(users|notify|feedback)(?=\/)/, '/api'],
];

/**
 * Translates what a browser asks for into what this application serves. No
 * endpoint starts with one of the prefixes, so direct calls are not affected.
 */
export function rewriteUserInterfaceUrl(
    request: Pick<IncomingMessage, 'url' | 'method' | 'headers'>,
): string {
    const url = request.url || '/';
    for (const [prefix, replacement] of PREFIXES) {
        if (prefix.test(url)) return url.replace(prefix, replacement);
    }
    // The pages exist only in the browser. Other missing files stay a 404.
    const isPage =
        (request.method === 'GET' || request.method === 'HEAD') &&
        !/^\/(api|service)(?=[/?]|$)/.test(url) &&
        !!request.headers.accept?.includes('text/html');
    return isPage ? '/index.html' : url;
}

export async function serveUserInterface(
    app: NestFastifyApplication,
    directory: string,
): Promise<void> {
    await app.register(fastifyStatic, {
        root: directory,
        // One route per file: the UBS files service has the wildcard route.
        wildcard: false,
        decorateReply: false,
        preCompressed: true,
        setHeaders: (reply, path) => {
            // Everything else is checked for changes on every use.
            if (/-[A-Z0-9]{8}\.\w+(\.gz)?$/.test(path)) {
                reply.header(
                    'cache-control',
                    'public, max-age=31536000, immutable',
                );
            }
        },
    });
}
