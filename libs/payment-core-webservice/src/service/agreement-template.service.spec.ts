import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { AgreementTemplate } from '@tk-postral/postral-entities';
import {
    findAgreementTemplatePlaceholders,
    findUnknownAgreementTemplatePlaceholders,
} from '@tk-postral/payment-common';
import { In, IsNull, Not } from 'typeorm';
import { AgreementTemplateMapper } from '../mapper/agreement-template.mapper';
import {
    AgreementTemplateService,
    MAX_SELLER_OPEN_AGREEMENT_TEMPLATES,
    agreementTemplateSpecificity,
    normalizeAgreementTemplateInput,
} from './agreement-template.service';
import { TypeormSearchUtil } from './base/typeorm-search-util';

function template(overrides: Partial<AgreementTemplate> = {}): AgreementTemplate {
    return Object.assign(new AgreementTemplate(), {
        id: 'draft',
        key: 'DISTANCE_SALES',
        title: 'Mesafeli Satış Sözleşmesi',
        locale: 'tr-tr',
        entityGroup: null,
        entityName: null,
        sellerAccountId: null,
        content: 'Ürün: {{urunAdi}}',
        status: 'DRAFT',
        version: null,
        publishedAt: null,
        ...overrides,
    });
}

describe('AgreementTemplateService', () => {
    let rows: AgreementTemplate[];
    let manager: {
        findOne: jest.Mock;
        find: jest.Mock;
        save: jest.Mock;
        transaction: jest.Mock;
    };
    let repo: {
        manager: typeof manager;
        find: jest.Mock;
        create: jest.Mock;
        save: jest.Mock;
        remove: jest.Mock;
        count: jest.Mock;
    };
    let service: AgreementTemplateService;

    beforeEach(() => {
        rows = [];
        manager = {
            findOne: jest.fn(async (_: unknown, { where }: { where: { id: string } }) =>
                rows.find((row) => row.id === where.id) ?? null),
            find: jest.fn(async () => rows.filter((row) => row.id !== 'draft')),
            save: jest.fn(async (row: AgreementTemplate) => row),
            transaction: jest.fn(async (work: (m: typeof manager) => unknown) => work(manager)),
        };
        repo = {
            manager,
            find: jest.fn(async () => rows.filter((row) => row.status === 'PUBLISHED')),
            create: jest.fn((value: Partial<AgreementTemplate>) => template({ id: 'new', ...value })),
            save: jest.fn(async (row: AgreementTemplate) => row),
            remove: jest.fn(),
            count: jest.fn(async () => 0),
        };
        service = new AgreementTemplateService(repo as never, new AgreementTemplateMapper());
    });

    describe('normalizeAgreementTemplateInput', () => {
        it('trims, upper-cases keys and turns empty scope values into null', () => {
            expect(normalizeAgreementTemplateInput({
                key: ' distance_sales ', title: ' Başlık ', locale: 'TR-TR', content: 'x',
                entityGroup: ' ', entityName: undefined, sellerAccountId: '',
            })).toEqual({
                key: 'DISTANCE_SALES', title: 'Başlık', locale: 'tr-tr', content: 'x',
                entityGroup: null, entityName: null, sellerAccountId: null,
            });
        });

        it.each([
            [{ key: 'bad key', title: 't', content: 'x' }],
            [{ key: 'KEY', title: ' ', content: 'x' }],
            [{ key: 'KEY', title: 't', content: ' ' }],
            [{ key: 'KEY', title: 't', content: 'x', locale: 'turkish' }],
            [{ key: 'KEY', title: 't', content: 'x', entityName: 'QUESTION_BOOK' }],
        ])('rejects invalid input %#', (input) => {
            expect(() => normalizeAgreementTemplateInput(input)).toThrow(BadRequestException);
        });
    });

    it('finds known and unknown placeholders', () => {
        expect(findAgreementTemplatePlaceholders('{{urunAdi}} {{ urunAdi }} {{kitapAdi}}'))
            .toEqual(['urunAdi', 'kitapAdi']);
        expect(findUnknownAgreementTemplatePlaceholders('{{urunAdi}} {{kitapAdi}}')).toEqual(['kitapAdi']);
    });

    it('scores scope specificity and rejects mismatching scopes', () => {
        const context = { key: 'K', entityGroup: 'LOTUS_QB', entityName: 'QUESTION_BOOK', sellerAccountId: 's1' };
        expect(agreementTemplateSpecificity(template(), context)).toBe(0);
        expect(agreementTemplateSpecificity(template({ entityGroup: 'LOTUS_QB' }), context)).toBe(1);
        expect(agreementTemplateSpecificity(
            template({ entityGroup: 'LOTUS_QB', entityName: 'QUESTION_BOOK' }), context,
        )).toBe(3);
        expect(agreementTemplateSpecificity(template({ sellerAccountId: 's1' }), context)).toBe(4);
        expect(agreementTemplateSpecificity(template({ sellerAccountId: 's2' }), context)).toBe(-1);
        expect(agreementTemplateSpecificity(template({ entityGroup: 'OTHER' }), context)).toBe(-1);
    });

    it('resolves the most specific published template', async () => {
        rows = [
            template({ id: 'global', status: 'PUBLISHED', version: 3 }),
            template({ id: 'group', status: 'PUBLISHED', version: 1, entityGroup: 'LOTUS_QB' }),
            template({ id: 'other-seller', status: 'PUBLISHED', version: 1, sellerAccountId: 'x' }),
        ];
        await expect(service.resolve({ key: 'distance_sales', entityGroup: 'LOTUS_QB', sellerAccountId: 's' }))
            .resolves.toMatchObject({ id: 'group' });
        await expect(service.resolve({ key: 'DISTANCE_SALES', entityGroup: 'OTHER' }))
            .resolves.toMatchObject({ id: 'global' });
        rows = [];
        await expect(service.resolve({ key: 'DISTANCE_SALES' })).rejects.toThrow(NotFoundException);
    });

    it('publishes with the next scope version and archives the previous publication', async () => {
        const previous = template({ id: 'v2', status: 'PUBLISHED', version: 2 });
        const older = template({ id: 'v1', status: 'ARCHIVED', version: 1 });
        rows = [template(), previous, older];

        const result = await service.publish('draft');

        expect(result).toMatchObject({ id: 'draft', status: 'PUBLISHED', version: 3 });
        expect(result.publishedAt).toBeInstanceOf(Date);
        expect(previous.status).toBe('ARCHIVED');
        expect(older.status).toBe('ARCHIVED');
        expect(manager.find).toHaveBeenCalledWith(AgreementTemplate, expect.objectContaining({
            lock: { mode: 'pessimistic_write' },
        }));
    });

    it('refuses to publish unknown placeholders or non-drafts', async () => {
        rows = [template({ content: '{{kitapAdi}}' })];
        await expect(service.publish('draft')).rejects.toThrow('{{kitapAdi}}');
        rows = [template({ status: 'PUBLISHED', version: 1 })];
        await expect(service.publish('draft')).rejects.toThrow(ConflictException);
    });

    it('keeps published versions immutable and copies them into new drafts', async () => {
        rows = [template({ id: 'draft', status: 'PUBLISHED', version: 4 })];
        await expect(service.updateDraft('draft', { ...template(), content: 'yeni' }))
            .rejects.toThrow(ConflictException);
        await expect(service.removeDraft('draft')).rejects.toThrow(ConflictException);

        const copy = await service.copyToDraft('draft');
        expect(copy).toMatchObject({ id: 'new', status: 'DRAFT', version: null, content: 'Ürün: {{urunAdi}}' });
    });

    it('does not accept status or version from clients when updating drafts', async () => {
        rows = [template()];
        const updated = await service.updateDraft('draft', {
            ...template(), content: 'yeni', status: 'PUBLISHED', version: 99,
        });
        expect(updated).toMatchObject({ status: 'DRAFT', version: null, content: 'yeni' });
    });

    describe('admin access to seller texts', () => {
        it('hides seller drafts until they are submitted', async () => {
            const draft = template({ sellerAccountId: 'seller' });
            rows = [draft];
            await expect(service.getById('draft')).rejects.toThrow(NotFoundException);
            await expect(service.updateDraft('draft', template())).rejects.toThrow(NotFoundException);
            await expect(service.removeDraft('draft')).rejects.toThrow(NotFoundException);
            await expect(service.publish('draft')).rejects.toThrow(NotFoundException);
            expect(draft.status).toBe('DRAFT');

            draft.status = 'IN_REVIEW';
            await expect(service.getById('draft')).resolves.toMatchObject({ id: 'draft' });
        });

        it('lets admins write platform texts only', async () => {
            await expect(service.createDraft(template({ sellerAccountId: 'seller' }))).rejects.toThrow(BadRequestException);
            rows = [template({ sellerAccountId: 'seller', status: 'PUBLISHED', version: 1 })];
            await expect(service.copyToDraft('draft')).rejects.toThrow(ConflictException);
        });

        it('filters seller drafts out of the admin search but not the seller search', async () => {
            const search = jest.spyOn(TypeormSearchUtil, 'modelSearch')
                .mockResolvedValue({ map: () => ({ content: [] }) } as never);
            const filters = () => search.mock.calls[search.mock.calls.length - 1].slice(5);

            await service.search({ key: 'distance_sales' });
            expect(filters()).toEqual([
                { key: 'DISTANCE_SALES', status: Not('DRAFT') },
                { key: 'DISTANCE_SALES', status: 'DRAFT', sellerAccountId: IsNull() },
            ]);
            await service.search({ status: 'DRAFT', sellerAccountId: 'seller' });
            expect(filters()).toEqual([{ status: 'DRAFT', sellerAccountId: In([]) }]);
            await service.search({ status: 'IN_REVIEW' });
            expect(filters()).toEqual([{ status: 'IN_REVIEW' }]);
            await service.searchForSeller('seller', { sellerAccountId: 'other' });
            expect(filters()).toEqual([{ sellerAccountId: 'seller' }]);
            search.mockRestore();
        });
    });

    describe('submitting a text identical to the platform text', () => {
        const platform = (overrides: Partial<AgreementTemplate> = {}) =>
            template({ id: 'platform', status: 'PUBLISHED', version: 1, content: 'Bir\nİki', ...overrides });
        const draft = (overrides: Partial<AgreementTemplate> = {}) =>
            template({ sellerAccountId: 'seller', content: 'Bir\r\nİki\n', ...overrides });
        const own = (overrides: Partial<AgreementTemplate> = {}) =>
            template({ id: 'own', sellerAccountId: 'seller', status: 'PUBLISHED', version: 1, content: 'eski', ...overrides });
        const lotus = { entityGroup: 'LOTUS_QB', entityName: 'QUESTION_BOOK' };

        it('returns to the platform text without review', async () => {
            const previous = own();
            rows = [draft(), platform(), previous];
            await expect(service.submitForReview('seller', 'draft'))
                .resolves.toMatchObject({ status: 'ARCHIVED', version: null });
            expect(previous.status).toBe('ARCHIVED');
            expect(rows[1].status).toBe('PUBLISHED');
        });

        it('accepts a platform text with a narrower scope', async () => {
            rows = [draft(), platform(lotus)];
            await expect(service.submitForReview('seller', 'draft')).resolves.toMatchObject({ status: 'ARCHIVED' });
        });

        it.each([
            ['the content differs', [platform({ content: 'Bir\nÜç' })]],
            ['the title differs', [platform({ title: 'Başka' })]],
            ['only another seller has the same text', [platform({ sellerAccountId: 'other' })]],
            ['a wider text of the seller would be removed', [platform(lotus), own()]],
        ])('still needs review when %s', async (_, others) => {
            rows = [draft(), ...others];
            await expect(service.submitForReview('seller', 'draft')).resolves.toMatchObject({ status: 'IN_REVIEW' });
            expect(others.every((row) => row.status === 'PUBLISHED')).toBe(true);
        });

        it('still needs review when the platform text is wider, or stays shadowed', async () => {
            rows = [draft(lotus), platform()];
            await expect(service.submitForReview('seller', 'draft')).resolves.toMatchObject({ status: 'IN_REVIEW' });
            rows = [draft(lotus), platform(lotus), own()];
            await expect(service.submitForReview('seller', 'draft')).resolves.toMatchObject({ status: 'IN_REVIEW' });
        });
    });

    describe('seller texts', () => {
        it('ignores a product scope typed by the seller and keeps the scope of a copied text', async () => {
            await expect(service.createSellerDraft('seller', {
                ...template(), entityGroup: 'qwe', entityName: 'qwe',
            })).resolves.toMatchObject({ entityGroup: null, entityName: null });
            rows = [template({ sellerAccountId: 'seller', entityGroup: 'LOTUS_QB' })];
            await expect(service.updateSellerDraft('seller', 'draft', { ...template(), entityGroup: 'qwe' }))
                .resolves.toMatchObject({ entityGroup: 'LOTUS_QB', entityName: null });
        });

        it('forces the seller account and limits open templates', async () => {
            const created = await service.createSellerDraft('seller', {
                ...template(), sellerAccountId: 'someone-else', status: 'PUBLISHED',
            });
            expect(created).toMatchObject({ sellerAccountId: 'seller', status: 'DRAFT' });

            repo.count.mockResolvedValueOnce(MAX_SELLER_OPEN_AGREEMENT_TEMPLATES);
            await expect(service.createSellerDraft('seller', template())).rejects.toThrow(BadRequestException);
        });

        it("treats another seller's or a platform template as missing", async () => {
            rows = [template({ sellerAccountId: 'other' })];
            await expect(service.getForSeller('seller', 'draft')).rejects.toThrow(NotFoundException);
            await expect(service.updateSellerDraft('seller', 'draft', template())).rejects.toThrow(NotFoundException);
            await expect(service.submitForReview('seller', 'draft')).rejects.toThrow(NotFoundException);
            rows = [template({ status: 'PUBLISHED', version: 1 })];
            await expect(service.archiveForSeller('seller', 'draft')).rejects.toThrow(NotFoundException);
        });

        it('submits for review, locks the draft and lets the seller withdraw it', async () => {
            const draft = template({ sellerAccountId: 'seller', reviewNote: 'eski not' });
            rows = [draft];

            await expect(service.submitForReview('seller', 'draft'))
                .resolves.toMatchObject({ status: 'IN_REVIEW', reviewNote: null });
            expect(draft.submittedAt).toBeInstanceOf(Date);
            await expect(service.updateSellerDraft('seller', 'draft', template())).rejects.toThrow('İncelemedeki');
            await expect(service.removeSellerDraft('seller', 'draft')).rejects.toThrow(ConflictException);

            await expect(service.withdrawReview('seller', 'draft'))
                .resolves.toMatchObject({ status: 'DRAFT', submittedAt: null });
        });

        it('rejects unknown placeholders at submission', async () => {
            rows = [template({ sellerAccountId: 'seller', content: '{{kitapAdi}}' })];
            await expect(service.submitForReview('seller', 'draft')).rejects.toThrow('{{kitapAdi}}');
        });

        it('lets an admin send it back with a note or publish it', async () => {
            const draft = template({ sellerAccountId: 'seller', status: 'IN_REVIEW', submittedAt: new Date() });
            rows = [draft];
            await expect(service.reject('draft', '  Satıcı adresi eksik  '))
                .resolves.toMatchObject({ status: 'DRAFT', reviewNote: 'Satıcı adresi eksik', submittedAt: null });
            await expect(service.reject('draft')).rejects.toThrow(ConflictException);

            draft.status = 'IN_REVIEW';
            await expect(service.publish('draft'))
                .resolves.toMatchObject({ status: 'PUBLISHED', version: 1, reviewNote: null });
        });

        it('returns to the platform text by archiving only the seller\'s published texts of that key', async () => {
            const own = template({ id: 'own', sellerAccountId: 'seller', status: 'PUBLISHED', version: 2 });
            repo.find.mockImplementationOnce(async ({ where }: { where: Record<string, unknown> }) => {
                expect(where).toEqual({ sellerAccountId: 'seller', key: 'DISTANCE_SALES', locale: 'tr-tr', status: 'PUBLISHED' });
                return [own];
            });
            await expect(service.useDefaultForSeller('seller', 'distance_sales', undefined)).resolves.toBe(1);
            expect(own.status).toBe('ARCHIVED');
            await expect(service.useDefaultForSeller('seller', 'bad key', 'tr-tr')).rejects.toThrow(BadRequestException);
        });

        it('copies own templates or published platform texts into seller drafts', async () => {
            rows = [template({ id: 'platform', status: 'PUBLISHED', version: 2 })];
            await expect(service.copyForSeller('seller', 'platform'))
                .resolves.toMatchObject({ sellerAccountId: 'seller', status: 'DRAFT', content: 'Ürün: {{urunAdi}}' });

            rows = [template({ id: 'platform-draft' }), template({ id: 'other', sellerAccountId: 'other' })];
            await expect(service.copyForSeller('seller', 'platform-draft')).rejects.toThrow(NotFoundException);
            await expect(service.copyForSeller('seller', 'other')).rejects.toThrow(NotFoundException);
        });
    });
});
