import { usesIyzico } from './all-in-one';

describe('usesIyzico', () => {
    const settings = { POSTRAL_ALL_IN_ONE: 'true', IYZIPAY_API_KEY: 'key' };

    it('needs the All In One and an API key', () => {
        expect(usesIyzico(settings)).toBe(true);
        expect(usesIyzico({ ...settings, IYZIPAY_API_KEY: '' })).toBe(false);
        expect(usesIyzico({ IYZIPAY_API_KEY: 'key' })).toBe(false);
    });

    it('stays off in production, where the channel refuses to start', () => {
        expect(usesIyzico({ ...settings, NODE_ENV: 'production' })).toBe(false);
    });
});
