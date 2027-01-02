import {
    BadRequestException,
    ConflictException,
    ServiceUnavailableException,
} from '@nestjs/common';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { envDigest, readEnvFile } from './env-file';
import { EnvironmentSettingsService } from './environment-settings.service';
import {
    SUPERVISED_ENV_DIGEST,
    SUPERVISED_ENV_FILE,
    SUPERVISED_RUN_ID,
} from './supervised-process';

describe('EnvironmentSettingsService', () => {
    const before = { ...process.env };
    const supervisor = { restart: jest.fn() };
    let dir: string;
    let path: string;
    let service: EnvironmentSettingsService;

    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), 'postral-settings-'));
        path = join(dir, 'postral.env');
        writeFileSync(
            path,
            'PORT=3000\nPOSTRAL_DB_HOST=db\nPOSTRAL_DB_PASSWORD=hidden\n',
        );
        process.env.POSTRAL_ALL_IN_ONE = 'true';
        process.env[SUPERVISED_ENV_FILE] = path;
        process.env[SUPERVISED_ENV_DIGEST] = envDigest(readEnvFile(path));
        process.env[SUPERVISED_RUN_ID] = 'run';
        supervisor.restart.mockReset().mockResolvedValue(undefined);
        service = new EnvironmentSettingsService(supervisor);
    });

    afterEach(() => {
        process.env = { ...before };
        rmSync(dir, { recursive: true });
    });

    const variable = (name: string) =>
        service.status().variables!.find((v) => v.name === name);

    it('never returns secrets', () => {
        expect(JSON.stringify(service.status())).not.toContain('hidden');
        expect(variable('POSTRAL_DB_PASSWORD')).toMatchObject({ isSet: true });
        expect(variable('NX_SECRET_JWT')).toMatchObject({ isSet: false });
        expect(variable('POSTRAL_DB_HOST')).toMatchObject({ value: 'db' });
    });

    it('needs a restart only after a change', () => {
        expect(service.status().restartRequired).toBe(false);
        const values = { POSTRAL_DB_HOST: 'other', POSTRAL_DB_PASSWORD: null };
        expect(service.update({ values }, 'u').restartRequired).toBe(true);
        expect(readFileSync(path, 'utf8')).toBe(
            'PORT=3000\nPOSTRAL_DB_HOST=other\n',
        );
    });

    it.each<{ values: Record<string, unknown> }>([
        { values: { NODE_OPTIONS: '--require /tmp/x.js' } },
        { values: { PORT: '1' } },
        { values: { constructor: 'x' } },
        { values: { POSTRAL_DB_HOST: 'a\nNODE_OPTIONS=x' } },
        { values: { POSTRAL_DB_HOST: 5 } },
        { values: { POSTRAL_DB_PORT: 'abc' } },
        { values: { E5_TLS_ENABLED: 'yes' } },
        { values: { POSTRAL_DB_HOST: 'fine', PORT: '1' } },
    ])('refuses %j and writes nothing', ({ values }) => {
        const content = readFileSync(path, 'utf8');
        expect(() => service.update({ values }, 'u')).toThrow(
            BadRequestException,
        );
        expect(readFileSync(path, 'utf8')).toBe(content);
    });

    it('refuses input without values', () => {
        for (const input of [undefined, {}, { values: [] }, { values: 'x' }]) {
            expect(() => service.update(input, 'u')).toThrow(
                BadRequestException,
            );
        }
    });

    it('reports when the supervisor does not accept a restart', async () => {
        await service.restart('u');
        supervisor.restart.mockRejectedValue(new Error('no listener'));
        await expect(service.restart('u')).rejects.toThrow(
            ServiceUnavailableException,
        );
    });

    it.each([
        ['without an environment file', SUPERVISED_ENV_FILE],
        ['without the supervisor', SUPERVISED_RUN_ID],
        ['without the UBS services', 'POSTRAL_ALL_IN_ONE'],
    ])('is not available %s', async (_name, missing) => {
        delete process.env[missing];
        expect(service.status()).toEqual({ available: false });
        expect(() => service.update({ values: {} }, 'u')).toThrow(
            ConflictException,
        );
        await expect(service.restart('u')).rejects.toThrow(ConflictException);
    });
});
