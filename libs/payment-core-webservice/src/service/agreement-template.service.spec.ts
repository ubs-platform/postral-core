import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { AgreementTemplate } from '@tk-postral/postral-entities';
import {
    findAgreementTemplatePlaceholders,
    findUnknownAgreementTemplatePlaceholders,
} from '@tk-postral/payment-common';
import { AgreementTemplateMapper } from '../mapper/agreement-template.mapper';
import {
    AgreementTemplateService,
    agreementTemplateSpecificity,
    normalizeAgreementTemplateInput,
} from './agreement-template.service';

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
});
