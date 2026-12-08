import { ConflictException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { AgreementPresentation, AgreementTemplate, PaymentAgreement } from '@tk-postral/postral-entities';
import { PaymentInitDTO } from '@tk-postral/payment-common';
import {
    AgreementRenderService,
    agreementContentHash,
    agreementSaleHash,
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
    let presentations: Map<string, AgreementPresentation>;
    let clock: Date;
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
        presentations = new Map();
        clock = new Date('2026-12-03T22:30:00Z');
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
            presentationRepository,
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
        service.now = () => clock;
    });

    /** `update(criteria, patch)`: `id` dışındaki ölçütler `IsNull()` olarak kullanılır. */
    function updateWhereNull(criteria: Record<string, unknown>, patch: Partial<AgreementPresentation>) {
        const row = presentations.get(criteria['id'] as string);
        const matches = row && Object.keys(criteria).filter((key) => key !== 'id')
            .every((key) => (row as unknown as Record<string, unknown>)[key] == null);
        if (matches) {
            Object.assign(row, patch);
        }
        return { affected: matches ? 1 : 0 };
    }

    const presentationRepository = {
        save: jest.fn(async (row: AgreementPresentation) => {
            const stored = Object.assign(row, { id: `presentation-${presentations.size + 1}` });
            presentations.set(stored.id, stored);
            return stored;
        }),
        findOne: jest.fn(async ({ where }: { where: { id: string } }) => presentations.get(where.id) ?? null),
        find: jest.fn(async () => [...presentations.values()]),
        update: jest.fn(async (criteria: Record<string, unknown>, patch: Partial<AgreementPresentation>) =>
            updateWhereNull(criteria, patch)),
    } as never;
    const manager = { update: jest.fn(async (_entity: unknown, criteria: Record<string, unknown>, patch: Partial<AgreementPresentation>) =>
        updateWhereNull(criteria, patch)) } as never;
    const buyerUser = { id: 'buyer-user', roles: [] } as never;
    const client = { ipAddress: '203.0.113.7', userAgent: 'Firefox' };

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

    it('checks account ownership before presenting to a user', async () => {
        authUtil.checkUserEntityOwnership.mockRejectedValueOnce(new UnauthorizedException('no'));
        await expect(service.present({ ...input, ...input.context } as never, { id: 'u' } as never))
            .rejects.toThrow(UnauthorizedException);
        expect(authUtil.checkUserEntityOwnership).toHaveBeenCalledWith(
            'GETID', { id: 'u' }, { id: 'buyer' }, undefined, 'ACCOUNT', 'account');
        expect(presentations.size).toBe(0);
    });

    it('lets admins present texts for any account', async () => {
        await service.present({ ...input, ...input.context } as never, { id: 'admin', roles: ['POSTRAL-ADMIN'] } as never);
        expect(authUtil.checkUserEntityOwnership).not.toHaveBeenCalled();
    });

    it('records who was shown which texts, when and from where', async () => {
        const result = await service.present({ ...input, ...input.context } as never, buyerUser, client);

        const stored = presentations.get(result.id)!;
        expect(result.documents).toHaveLength(1);
        expect(stored).toMatchObject({
            userId: 'buyer-user', customerAccountId: 'buyer', presentedIp: 'enc:203.0.113.7', presentedUserAgent: 'Firefox',
            saleHash: agreementSaleHash({ ...input, saleMode: 'DEFAULT' }),
        });
        expect(stored.acceptedAt).toBeFalsy();
        expect(JSON.parse(stored.documents)).toEqual([
            { templateId: 'global-ds', contentHash: result.documents[0].contentHash },
        ]);
        expect(result.expiresAt.getTime() - clock.getTime()).toBe(30 * 60 * 1000);
    });

    it('lets only the presented user accept, once and before expiry', async () => {
        const { id } = await service.present({ ...input, ...input.context } as never, buyerUser, client);

        await expect(service.accept(id, { id: 'other', roles: [] } as never)).rejects.toThrow(NotFoundException);
        const first = await service.accept(id, buyerUser, { ipAddress: '198.51.100.1', userAgent: 'Chrome' });
        expect(presentations.get(id)).toMatchObject({ acceptedIp: 'enc:198.51.100.1', acceptedUserAgent: 'Chrome' });

        clock = new Date(clock.getTime() + 60_000);
        await expect(service.accept(id, buyerUser)).resolves.toEqual(first);

        const late = await service.present({ ...input, ...input.context } as never, buyerUser);
        clock = new Date(clock.getTime() + 31 * 60 * 1000);
        await expect(service.accept(late.id, buyerUser)).rejects.toThrow('süresi doldu');
    });

    describe('prepareAcceptedAgreements', () => {
        const init = (agreementPresentationId?: string, overrides: Partial<PaymentInitDTO> = {}) => new PaymentInitDTO({
            type: 'PURCHASE', currency: 'TRY', saleMode: 'DEFAULT', items: input.items,
            customerAccountId: 'buyer', agreementPresentationId, ...overrides,
        });
        const presentAndAccept = async () => {
            const presentation = await service.present({ ...input, ...input.context } as never, buyerUser, client);
            await service.accept(presentation.id, buyerUser, client);
            return presentation;
        };

        it('requires an accepted presentation of the same user', async () => {
            await expect(service.prepareAcceptedAgreements(init(), buyerUser)).rejects.toThrow(ConflictException);

            const shown = await service.present({ ...input, ...input.context } as never, buyerUser, client);
            await expect(service.prepareAcceptedAgreements(init(shown.id), buyerUser)).rejects.toThrow('onaylanmadan');

            await service.accept(shown.id, buyerUser, client);
            await expect(service.prepareAcceptedAgreements(init(shown.id), { id: 'other', roles: [] } as never))
                .rejects.toThrow('onaylanmadan');
            await expect(service.prepareAcceptedAgreements(init(shown.id), null)).rejects.toThrow('onaylanmadan');
        });

        it('snapshots the accepted texts with the presentation and its context', async () => {
            const presentation = await presentAndAccept();

            const [snapshot] = await service.prepareAcceptedAgreements(init(presentation.id), buyerUser);

            expect(snapshot).toMatchObject({
                templateId: 'global-ds', templateVersion: 1, sellerAccountId: 'seller',
                contentHash: presentation.documents[0].contentHash, content: `enc:${presentation.documents[0].content}`,
                presentationId: presentation.id, userId: 'buyer-user', acceptedAt: clock,
            });
            // Bağlam istemciden değil, gösterim kaydından gelir.
            expect(presentation.documents[0].content).toContain('3 aylık');
        });

        it('rejects a different sale, a changed text, an expired or a used presentation', async () => {
            const presentation = await presentAndAccept();

            await expect(service.prepareAcceptedAgreements(init(presentation.id, {
                items: [{ ...input.items[0], variation: '6months' }],
            }), buyerUser)).rejects.toThrow('değişti');

            calcItems[0].totalAmount = 150;
            await expect(service.prepareAcceptedAgreements(init(presentation.id), buyerUser)).rejects.toThrow('değişti');
            calcItems[0].totalAmount = 120;

            await service.consumePresentation(manager, presentation.id, 'payment-1');
            await expect(service.prepareAcceptedAgreements(init(presentation.id), buyerUser)).rejects.toThrow('başka bir ödemede');
            await expect(service.consumePresentation(manager, presentation.id, 'payment-2')).rejects.toThrow(ConflictException);
            expect(presentations.get(presentation.id)).toMatchObject({ paymentId: 'payment-1' });

            const later = await presentAndAccept();
            clock = new Date(clock.getTime() + 31 * 60 * 1000);
            await expect(service.prepareAcceptedAgreements(init(later.id), buyerUser)).rejects.toThrow('süresi doldu');
        });

        it('skips refunds and sales without matching templates', async () => {
            await expect(service.prepareAcceptedAgreements(new PaymentInitDTO({ ...init(), type: 'REFUND' }), buyerUser))
                .resolves.toEqual([]);
            published = [];
            await expect(service.prepareAcceptedAgreements(init(), buyerUser)).resolves.toEqual([]);
        });
    });

    it('returns decrypted snapshots only to related users, with acceptance details for admins', async () => {
        presentations.set('pr', Object.assign(new AgreementPresentation(), {
            id: 'pr', userId: 'buyer-user', presentedAt: clock, acceptedAt: clock, acceptedIp: 'enc:203.0.113.7', acceptedUserAgent: 'Firefox',
        }));
        saved = [Object.assign(new PaymentAgreement(), {
            id: 's', paymentId: 'p', content: 'enc:metin', key: 'DISTANCE_SALES', presentationId: 'pr',
        })];
        const payment = { id: 'p', customerAccountId: 'buyer', items: [{ sellerAccountId: 'seller' }] };

        await expect(service.findForPayment(payment, { id: 'stranger', roles: [] } as never)).rejects.toThrow(UnauthorizedException);
        ownedAccountIds = ['seller'];
        await expect(service.findForPayment(payment, { id: 'seller-user', roles: [] } as never))
            .resolves.toMatchObject([{ id: 's', content: 'metin', audit: null }]);
        ownedAccountIds = [];
        await expect(service.findForPayment(payment, { id: 'admin', roles: ['POSTRAL-ADMIN'] } as never))
            .resolves.toMatchObject([{ audit: { userId: 'buyer-user', ipAddress: '203.0.113.7', userAgent: 'Firefox' } }]);
    });
});
