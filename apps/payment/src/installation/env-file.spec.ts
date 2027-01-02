import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { parseEnv } from 'util';
import {
    changeEnvContent,
    envDigest,
    findEnvFile,
    readEnvFile,
    writeEnvFile,
} from './env-file';

describe('environment file', () => {
    let dir: string;
    beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'postral-env-'))));
    afterEach(() => rmSync(dir, { recursive: true }));

    it('is found beside the started file, or where the variable says', () => {
        const main = join(dir, 'main.js');
        expect(findEnvFile({}, main)).toBeUndefined();
        const beside = join(dir, 'postral.env');
        writeFileSync(beside, 'A=1');
        expect(findEnvFile({}, main)).toBe(beside);
        const other = join(dir, 'other.env');
        expect(() => findEnvFile({ POSTRAL_ENV_FILE: other }, main)).toThrow();
        writeFileSync(other, 'A=2');
        expect(findEnvFile({ POSTRAL_ENV_FILE: other }, main)).toBe(other);
    });

    it('changes only the given variables', () => {
        const content = '# database\nA=1\nexport B=2\n\n#A=old\nC=3\n';
        expect(changeEnvContent(content, { B: '5', C: null, D: 'new' })).toBe(
            '# database\nA=1\nB=5\n\n#A=old\nD=new\n',
        );
    });

    it('keeps Windows line endings and replaces repeated definitions', () => {
        expect(changeEnvContent('A=1\r\nB=2\r\nA=3\r\n', { A: '4' })).toBe(
            'A=4\r\nB=2\r\n',
        );
    });

    it.each([
        'a b',
        ' edges ',
        'pass#word',
        "it's",
        'say "hi"',
        `'"`,
        'C:\\new\\certs',
        '$HOME=x',
        '`',
        'şifre',
    ])('reads back %j as it was written', (value) => {
        const content = changeEnvContent('X=1', { A: value });
        expect(parseEnv(content)).toEqual({ X: '1', A: value });
    });

    it('refuses values that would add a line or cannot be quoted', () => {
        expect(() => changeEnvContent('', { A: '1\nB=2' })).toThrow();
        expect(() => changeEnvContent('', { A: '# \'"`' })).toThrow();
    });

    it('refuses to break a value that covers several lines', () => {
        const content = 'A="first\nB=second"\nC=1\n';
        expect(() => changeEnvContent(content, { A: 'x' })).toThrow();
    });

    it('compares values, not comments and order', () => {
        const digest = (text: string) =>
            envDigest(parseEnv(text) as Record<string, string>);
        expect(digest('A=1\nB=2')).toBe(digest('# x\nB=2\nA="1"'));
        expect(digest('A=1')).not.toBe(digest('A=2'));
        // The same value is expected in envfile_test.go of the supervisor.
        expect(digest('# x\nB=ş 2\nA="1"')).toBe(
            '5702ff6c24751b066e09814bf0903490e8b9a47338f3a900ee24ee8c3c00cf91',
        );
    });

    it('keeps the permissions of the file', () => {
        const path = join(dir, 'postral.env');
        writeFileSync(path, 'A=1', { mode: 0o640 });
        const mode = statSync(path).mode;
        writeEnvFile(path, 'A=2');
        expect(readEnvFile(path)).toEqual({ A: '2' });
        expect(statSync(path).mode).toBe(mode);
        writeEnvFile(`${path}.last-good`, 'A=2');
        expect(statSync(`${path}.last-good`).mode & 0o777).toBe(0o600);
        expect(readFileSync(path, 'utf8')).toBe('A=2');
    });
});
