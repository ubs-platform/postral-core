import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { findUserInterface, rewriteUserInterfaceUrl } from './user-interface';

describe('user interface', () => {
    const rewrite = (url: string, accept = '*/*', method = 'GET') =>
        rewriteUserInterfaceUrl({ url, method, headers: { accept } });

    it.each([
        ['/api/users/auth', '/api/auth'],
        ['/api/users/user?x=/api/users/', '/api/user?x=/api/users/'],
        ['/api/notify/email-template', '/api/email-template'],
        ['/api/feedback/user-message', '/api/user-message'],
        ['/service/payment/api/account', '/api/account'],
        ['/service/cscd/api/cscd', '/api/cscd'],
    ])('translates %s', (url, expected) => {
        expect(rewrite(url)).toBe(expected);
        expect(rewrite(url, 'text/html', 'POST')).toBe(expected);
        // Behind a proxy that has already translated it.
        expect(rewrite(expected)).toBe(expected);
    });

    it.each(['/api/file/x', '/api/user', '/api/usersx/1', '/service/other'])(
        'leaves %s alone',
        (url) => expect(rewrite(url, 'text/html')).toBe(url),
    );

    it('answers pages with the index, but not missing files or changes', () => {
        const html = 'text/html,application/xhtml+xml';
        expect(rewrite('/', html)).toBe('/index.html');
        expect(rewrite('/admin/user/john.doe?a=1', html)).toBe('/index.html');
        expect(rewrite('/apian', html)).toBe('/index.html');
        expect(rewrite('/chunk-OLD.js')).toBe('/chunk-OLD.js');
        expect(rewrite('/admin', html, 'POST')).toBe('/admin');
    });

    it('is found beside the started file, or where the variable says', () => {
        const dir = mkdtempSync(join(tmpdir(), 'postral-ui-'));
        const main = join(dir, 'main.js');
        expect(findUserInterface({}, main)).toBeUndefined();
        const env = { POSTRAL_UI_DIRECTORY: dir };
        expect(() => findUserInterface(env, main)).toThrow();
        mkdirSync(join(dir, 'public'));
        writeFileSync(join(dir, 'public', 'index.html'), '');
        expect(findUserInterface({}, main)).toBe(join(dir, 'public'));
        writeFileSync(join(dir, 'index.html'), '');
        expect(findUserInterface(env, main)).toBe(dir);
        rmSync(dir, { recursive: true });
    });
});
