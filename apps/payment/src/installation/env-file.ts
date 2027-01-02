import { createHash } from 'crypto';
import {
    existsSync,
    readFileSync,
    realpathSync,
    renameSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'fs';
import { dirname, join, resolve } from 'path';
import { parseEnv } from 'util';

export type EnvValues = Record<string, string>;

/**
 * The environment file of an installed application: `POSTRAL_ENV_FILE`, or
 * `postral.env` beside the started file. Undefined without one, as in Docker
 * and in development.
 */
export function findEnvFile(
    env: NodeJS.ProcessEnv = process.env,
    startedFile: string = process.argv[1],
): string | undefined {
    if (env.POSTRAL_ENV_FILE) {
        const path = resolve(env.POSTRAL_ENV_FILE);
        if (!existsSync(path)) {
            throw new Error(`POSTRAL_ENV_FILE does not exist: ${path}`);
        }
        return path;
    }
    const path = join(dirname(resolve(startedFile)), 'postral.env');
    return existsSync(path) ? path : undefined;
}

export function readEnvFile(path: string): EnvValues {
    return parseEnv(readFileSync(path, 'utf8')) as EnvValues;
}

/**
 * Same for files with the same values, whatever their comments and order. The
 * supervisor calculates it in the same way (`envfile.go`).
 */
export function envDigest(values: EnvValues): string {
    const hash = createHash('sha256');
    for (const name of Object.keys(values).sort()) {
        hash.update(`${name}\0${values[name]}\0`);
    }
    return hash.digest('hex');
}

/** Writes a value so that reading it gives the same value again. */
function formatLine(name: string, value: string): string {
    if (/[\r\n\0]/.test(value)) {
        throw new Error(`${name} must be a single line`);
    }
    const line = [value, `'${value}'`, `"${value}"`, `\`${value}\``]
        .map((text) => `${name}=${text}`)
        .find((text) => parseEnv(text)[name] === value);
    if (!line) {
        throw new Error(`${name} has quotes that cannot be written together`);
    }
    return line;
}

/**
 * Returns the content with the given variables changed (`null` removes one).
 * Comments, order and every other variable stay as they are.
 */
export function changeEnvContent(
    content: string,
    changes: Record<string, string | null>,
): string {
    const eol = content.includes('\r\n') ? '\r\n' : '\n';
    const lines = content.split(/\r?\n/);
    const expected = { ...parseEnv(content) } as EnvValues;

    for (const [name, value] of Object.entries(changes)) {
        const isThisVariable = new RegExp(`^\\s*(export\\s+)?${name}\\s*=`);
        // The last definition is the one that counts, so older ones go.
        const position = lines.findIndex((line) => isThisVariable.test(line));
        const kept = lines.filter((line) => !isThisVariable.test(line));
        lines.splice(0, lines.length, ...kept);
        delete expected[name];
        if (value === null) continue;

        const line = formatLine(name, value);
        if (position >= 0) lines.splice(position, 0, line);
        else if (lines.at(-1) === '') lines.splice(-1, 0, line);
        else lines.push(line);
        expected[name] = value;
    }

    const changed = lines.join(eol);
    // For example a value over several lines, which was written by hand.
    if (envDigest(parseEnv(changed) as EnvValues) !== envDigest(expected)) {
        throw new Error('The environment file is too complex to change');
    }
    return changed;
}

/** Replaces the file in one step, so that a crash cannot leave half of it. */
export function writeEnvFile(path: string, content: string): void {
    const target = existsSync(path) ? realpathSync(path) : path;
    const mode = existsSync(target) ? statSync(target).mode & 0o777 : 0o600;
    const temporary = `${target}.${process.pid}.tmp`;
    try {
        writeFileSync(temporary, content, { mode });
        renameSync(temporary, target);
    } catch (error) {
        rmSync(temporary, { force: true });
        throw error;
    }
}
