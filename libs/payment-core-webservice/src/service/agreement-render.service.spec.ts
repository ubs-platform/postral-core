import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { AgreementTemplate, PaymentAgreement } from '@tk-postral/postral-entities';
import { PaymentInitDTO } from '@tk-postral/payment-common';
import {
    AgreementRenderService,
    agreementContentHash,
    formatAgreementAddress,
} from './agreement-render.service';

// Render servisi bu servisleri yalnızca DI token'ı olarak kullanır; ağır bağımlılıkları yüklenmesin.
jest.mock('./account.service', () => ({ AccountService: class {} }));
jest.mock('./address.service', () => ({ AddressService: class {} }));
jest.mock('./auth-util.service', () => ({ AuthUtilService: class {} }));
jest.mock('./order-calculation.service', () => ({ OrderCalculationService: class {} }));
jest.mock('./payment-channel-config.service', () => ({ PaymentChannelConfigService: class {} }));

function template(overrides: Partial<AgreementTemplate>): AgreementTemplate {
    return Object.assign(new AgreementTemplate(), {
        id: 'global-ds', key: 'DISTANCE_SALES', title: 'Mesafeli Satış Sözleşmesi', locale: 'tr-tr',
        entityGroup: null, entityName: null, sellerAccountId: null, status: 'PUBLISHED', version: 1,
        content: 'Satıcı {{saticiUnvan}} / VKN {{saticiVergiNo}} / Alıcı {{aliciAdi}} ({{aliciAdres}}) / '
            + '{{urunAdi}} {{varyant}} x{{adet}} = {{toplamTutar}} (KDV {{vergiTutari}}) / {{odemeYontemi}} / {{siparisTarihi}}',
        ...overrides,
    });
}

describe('AgreementRenderService', () => {
    let published: AgreementTemplate[];
    let accounts: Record<string, Record<string, unknown>>;
    let calcItems: Record<string, unknown>[];
    let saved: PaymentAgreement[];
    let ownedAccountIds: string[];
    let service: AgreementRenderService;
    const cryption = {
        encryptWithConfig: jest.fn((text: string) => `enc:${text}`),
        decryptWithConfig: jest.fn((text: string) => text.replace(/^enc:/, '')),
    };
    const authUtil = {
        checkUserEntityOwnership: jest.fn(),
        fetchUserAccountIds: jest.fn(async () => ownedAccountIds),
    };

    beforeEach(() => {
        jest.clearAllMocks();
        published = [template({})];
        ownedAccountIds = [];
        saved = [];
        accounts = {
            buyer: { id: 'buyer', name: 'Ayşe <b>Yılmaz</b>', defaultAddressId: 'buyer-address', emailAddress: 'a@x.com' },
            seller: { id: 'seller', name: 'Yayınevi A.Ş.', type: 'COMMERCIAL', legalIdentity: '1234567890', defaultAddressId: 'seller-address' },
            person: { id: 'person', name: 'Bireysel Yazar', type: 'INDIVIDUAL', legalIdentity: '11111111111' },
        };
        calcItems = [{
            name: 'Kitap *1*', variation: '3months', quantity: 1, totalAmount: 120, taxAmount: 20,
            sellerAccountId: 'seller', entityGroup: 'LOTUS_QB', entityName: 'QUESTION_BOOK',
        }];
        const addresses: Record<string, Record<string, string>> = {
            'buyer-address': { streetName: 'Atatürk Cd.', buildingNumber: '5', cityName: 'İzmir', postalZone: '35000', country: 'TR' },
            'seller-address': { streetName: 'Bağdat Cd.', cityName: 'İstanbul', country: 'TR' },
        };
        service = new AgreementRenderService(
            { find: jest.fn(async () => published) } as never,
            {
                find: jest.fn(async ({ where }: { where: { paymentId: string } }) =>
                    saved.filter((row) => row.paymentId === where.paymentId)),
            } as never,
            {
                calculateTotalAmount: jest.fn(async () => ({ items: calcItems, totalAmount: 0, totalTaxAmount: 0, taxes: [] })),
            } as never,
            {
                fetchOne: jest.fn(async (id: string) => accounts[id] ?? null),
                findAccountForAuthorization: jest.fn(async (id: string) => ({ id, isExternal: false })),
            } as never,
            { fetchOne: jest.fn(async (id: string) => addresses[id] ?? null) } as never,
            { fetchAll: jest.fn(async () => ({ content: [{ name: 'Kredi Kartı' }] })) } as never,
            authUtil as never,
            cryption as never,
        );
        service.now = () => new Date('2026-12-03T22:30:00Z');
    });

    const input = {
        items: [{ entityGroup: 'LOTUS_QB', entityName: 'QUESTION_BOOK', entityId: 'book', variation: '3months', quantity: 1 }],
        customerAccountId: 'buyer',
        currency: 'TRY',
        context: { paymentChannelId: 'iyzico', variationLabels: { '3months': '3 aylık' } },
    };

    it('formats addresses', () => {
        expect(formatAgreementAddress({ streetName: 'A Sk.', buildingNumber: '3', postalZone: '34000', cityName: 'İstanbul', country: 'TR' } as never))
            .toBe('A Sk. No: 3, 34000 İstanbul, TR');
        expect(formatAgreementAddress(null)).toBe('');
    });

    it('fills seller, buyer, item and payment values with escaping and a content hash', async () => {
        const [document] = await service.render(input);

        expect(document).toMatchObject({ templateId: 'global-ds', key: 'DISTANCE_SALES', version: 1, sellerAccountId: 'seller' });
        expect(document.content).toContain('Satıcı Yayınevi A\\.Ş\\.');
        expect(document.content).toContain('VKN 1234567890');
        expect(document.content).toContain('Ayşe &lt;b&gt;Yılmaz&lt;\\/b&gt;');
        expect(document.content).toContain('Atatürk Cd\\. No\\: 5\\, 35000 İzmir\\, TR');
        expect(document.content).toContain('Kitap \\*1\\* 3 aylık x1');
        expect(document.content).toContain('Kredi Kartı');
        // İstanbul saatiyle ertesi gün
        expect(document.content).toContain('04\\.12\\.2026');
        expect(document.contentHash).toBe(agreementContentHash('global-ds', document.content));
    });

    it('does not expose an individual seller identity number and returns nothing without templates', async () => {
        calcItems[0].sellerAccountId = 'person';
        const [document] = await service.render(input);
        expect(document.content).toContain('VKN —');
        expect(document.content).not.toContain('11111111111');

        published = [];
        await expect(service.render(input)).resolves.toEqual([]);
    });

    it('renders the most specific template per key and seller group', async () => {
        published = [
            template({}),
            template({ id: 'seller-ds', sellerAccountId: 'seller', content: 'Özel {{saticiUnvan}}' }),
            template({ id: 'pre', key: 'PRE_INFORMATION', entityGroup: 'LOTUS_QB', content: 'ÖBF {{urunAdi}}' }),
        ];
        calcItems.push({ ...calcItems[0], name: 'Başka', sellerAccountId: 'person' });

        const documents = await service.render(input);

        expect(documents.map((d) => [d.sellerAccountId, d.templateId])).toEqual([
            ['seller', 'seller-ds'], ['seller', 'pre'], ['person', 'global-ds'], ['person', 'pre'],
        ]);
    });

    it('checks account ownership before rendering for a user', async () => {
        authUtil.checkUserEntityOwnership.mockRejectedValueOnce(new UnauthorizedException('no'));
        await expect(service.renderForUser({ ...input, ...input.context } as never, { id: 'u' } as never))
            .rejects.toThrow(UnauthorizedException);
        expect(authUtil.checkUserEntityOwnership).toHaveBeenCalledWith(
            'GETID', { id: 'u' }, { id: 'buyer' }, undefined, 'ACCOUNT', 'account');
    });

    describe('prepareAcceptedAgreements', () => {
        const init = (agreements?: { templateId: string; contentHash: string }[]) => new PaymentInitDTO({
            type: 'PURCHASE', currency: 'TRY', saleMode: 'DEFAULT', items: input.items,
            customerAccountId: 'buyer', agreements, agreementContext: input.context,
        });

        it('requires every rendered document to be accepted unchanged', async () => {
            const [document] = await service.render(input);
            await expect(service.prepareAcceptedAgreements(init())).rejects.toThrow(ConflictException);
            await expect(service.prepareAcceptedAgreements(init([{ templateId: 'global-ds', contentHash: 'stale' }])))
                .rejects.toThrow('değişti');

            const [snapshot] = await service.prepareAcceptedAgreements(init([
                { templateId: 'global-ds', contentHash: document.contentHash },
            ]));
            expect(snapshot).toMatchObject({
                templateId: 'global-ds', templateVersion: 1, sellerAccountId: 'seller',
                contentHash: document.contentHash, content: `enc:${document.content}`,
            });
        });

        it('skips refunds and sales without matching templates', async () => {
            await expect(service.prepareAcceptedAgreements(new PaymentInitDTO({ ...init(), type: 'REFUND' })))
                .resolves.toEqual([]);
            published = [];
            await expect(service.prepareAcceptedAgreements(init())).resolves.toEqual([]);
        });
    });

    it('returns decrypted snapshots only to related users or admins', async () => {
        saved = [Object.assign(new PaymentAgreement(), { id: 's', paymentId: 'p', content: 'enc:metin', key: 'DISTANCE_SALES' })];
        const payment = { id: 'p', customerAccountId: 'buyer', items: [{ sellerAccountId: 'seller' }] };

        await expect(service.findForPayment(payment, { id: 'stranger', roles: [] } as never)).rejects.toThrow(UnauthorizedException);
        ownedAccountIds = ['seller'];
        await expect(service.findForPayment(payment, { id: 'seller-user', roles: [] } as never))
            .resolves.toMatchObject([{ id: 's', content: 'metin' }]);
        ownedAccountIds = [];
        await expect(service.findForPayment(payment, { id: 'admin', roles: ['ADMIN'] } as never))
            .resolves.toHaveLength(1);
    });
});
