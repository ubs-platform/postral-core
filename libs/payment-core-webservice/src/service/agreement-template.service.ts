import {
    BadRequestException,
    ConflictException,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { AgreementTemplate } from '@tk-postral/postral-entities';
import {
    AgreementTemplateDTO,
    AgreementTemplateResolveDTO,
    AgreementTemplateSearchDTO,
    findUnknownAgreementTemplatePlaceholders,
} from '@tk-postral/payment-common';
import { SearchResult } from '@ubs-platform/crud-base-common';
import { EntityManager, FindOptionsWhere, IsNull, Repository } from 'typeorm';
import { AgreementTemplateMapper } from '../mapper/agreement-template.mapper';
import { TypeormSearchUtil } from './base/typeorm-search-util';

const KEY_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/;
const LOCALE_PATTERN = /^[a-z]{2}-[a-z]{2}$/;
const MAX_CONTENT_LENGTH = 1_000_000;
const STATUSES = ['DRAFT', 'PUBLISHED', 'ARCHIVED'];

type AgreementTemplateScope = Pick<
    AgreementTemplate,
    'key' | 'locale' | 'entityGroup' | 'entityName' | 'sellerAccountId'
>;

function optionalText(value: unknown, field: string, maxLength: number): string | null {
    if (value === undefined || value === null) {
        return null;
    }
    if (typeof value !== 'string') {
        throw new BadRequestException(`AGREEMENT_TEMPLATE_INVALID_${field}`);
    }
    const trimmed = value.trim();
    if (trimmed.length > maxLength) {
        throw new BadRequestException(`AGREEMENT_TEMPLATE_INVALID_${field}`);
    }
    return trimmed || null;
}

/**
 * İstekteki düzenlenebilir alanları doğrular ve normalize eder. Durum, sürüm ve
 * tarih alanları istemciden kabul edilmez.
 */
export function normalizeAgreementTemplateInput(
    dto: Partial<AgreementTemplateDTO> | undefined,
): Pick<AgreementTemplate, 'title' | 'content'> & AgreementTemplateScope {
    const key = optionalText(dto?.key, 'KEY', 64)?.toUpperCase();
    if (!key || !KEY_PATTERN.test(key)) {
        throw new BadRequestException(
            'Anahtar büyük harf, rakam ve alt çizgiden oluşmalıdır (ör. DISTANCE_SALES).',
        );
    }
    const title = optionalText(dto?.title, 'TITLE', 200);
    if (!title) {
        throw new BadRequestException('Başlık zorunludur.');
    }
    const locale = optionalText(dto?.locale, 'LOCALE', 10)?.toLowerCase() ?? 'tr-tr';
    if (!LOCALE_PATTERN.test(locale)) {
        throw new BadRequestException('Dil kodu "tr-tr" biçiminde olmalıdır.');
    }
    const entityGroup = optionalText(dto?.entityGroup, 'ENTITY_GROUP', 100);
    const entityName = optionalText(dto?.entityName, 'ENTITY_NAME', 100);
    if (entityName && !entityGroup) {
        throw new BadRequestException('Ürün adı kapsamı için ürün grubu da belirtilmelidir.');
    }
    const sellerAccountId = optionalText(dto?.sellerAccountId, 'SELLER_ACCOUNT_ID', 64);
    const content = typeof dto?.content === 'string' ? dto.content : '';
    if (!content.trim()) {
        throw new BadRequestException('İçerik boş olamaz.');
    }
    if (content.length > MAX_CONTENT_LENGTH) {
        throw new BadRequestException('İçerik çok uzun.');
    }
    return { key, title, locale, entityGroup, entityName, sellerAccountId, content };
}

/** Kapsam alanı boş olan şablon her değerle eşleşir; dolu olan daha özeldir. */
export function agreementTemplateSpecificity(
    template: Pick<AgreementTemplate, 'entityGroup' | 'entityName' | 'sellerAccountId'>,
    context: AgreementTemplateResolveDTO,
): number {
    const fields = [
        ['entityGroup', 1],
        ['entityName', 2],
        ['sellerAccountId', 4],
    ] as const;
    let score = 0;
    for (const [field, weight] of fields) {
        const value = template[field];
        if (value == null) {
            continue;
        }
        if (value !== context[field]) {
            return -1;
        }
        score += weight;
    }
    return score;
}

@Injectable()
export class AgreementTemplateService {
    constructor(
        @InjectRepository(AgreementTemplate)
        private readonly repo: Repository<AgreementTemplate>,
        private readonly mapper: AgreementTemplateMapper,
    ) {}

    async search(
        query: AgreementTemplateSearchDTO = {},
    ): Promise<SearchResult<AgreementTemplateDTO>> {
        const filter: FindOptionsWhere<AgreementTemplate> = {};
        for (const field of ['key', 'locale', 'entityGroup', 'entityName', 'sellerAccountId'] as const) {
            const value = query[field];
            if (typeof value === 'string' && value.trim()) {
                filter[field] = field === 'key' ? value.trim().toUpperCase() : value.trim();
            }
        }
        if (query.status && STATUSES.includes(query.status)) {
            filter.status = query.status;
        }
        const result = await TypeormSearchUtil.modelSearch(
            this.repo,
            query.size || 20,
            query.page || 0,
            { key: 'asc', updatedAt: 'desc' },
            [],
            filter,
        );
        return result.map((entity) => this.mapper.toDto(entity));
    }

    async getById(id: string): Promise<AgreementTemplateDTO> {
        return this.mapper.toDto(await this.findOrThrow(this.repo.manager, id));
    }

    async createDraft(dto: AgreementTemplateDTO): Promise<AgreementTemplateDTO> {
        const entity = this.repo.create({
            ...normalizeAgreementTemplateInput(dto),
            status: 'DRAFT',
            version: null,
            publishedAt: null,
        });
        return this.mapper.toDto(await this.repo.save(entity));
    }

    async updateDraft(id: string, dto: AgreementTemplateDTO): Promise<AgreementTemplateDTO> {
        const entity = await this.findOrThrow(this.repo.manager, id);
        this.assertDraft(entity);
        Object.assign(entity, normalizeAgreementTemplateInput(dto));
        return this.mapper.toDto(await this.repo.save(entity));
    }

    async removeDraft(id: string): Promise<void> {
        const entity = await this.findOrThrow(this.repo.manager, id);
        this.assertDraft(entity);
        await this.repo.remove(entity);
    }

    /** Var olan bir sürümün içeriğinden yeni bir taslak oluşturur. */
    async copyToDraft(id: string): Promise<AgreementTemplateDTO> {
        const source = await this.findOrThrow(this.repo.manager, id);
        const draft = this.repo.create({
            key: source.key,
            title: source.title,
            locale: source.locale,
            entityGroup: source.entityGroup,
            entityName: source.entityName,
            sellerAccountId: source.sellerAccountId,
            content: source.content,
            status: 'DRAFT',
            version: null,
            publishedAt: null,
        });
        return this.mapper.toDto(await this.repo.save(draft));
    }

    /**
     * Taslağı yayımlar: kapsamdaki en büyük sürümün bir fazlasını atar ve aynı
     * kapsamda yayında olan sürümü arşivler. Kapsam satırları kilitlenir, böylece
     * eşzamanlı yayınlar aynı sürüm numarasını alamaz.
     */
    async publish(id: string): Promise<AgreementTemplateDTO> {
        const published = await this.repo.manager.transaction(async (manager) => {
            const entity = await this.findOrThrow(manager, id, true);
            this.assertDraft(entity);
            const unknown = findUnknownAgreementTemplatePlaceholders(entity.content);
            if (unknown.length) {
                throw new BadRequestException(
                    `Tanımsız yer tutucular: ${unknown.map((key) => `{{${key}}}`).join(', ')}`,
                );
            }
            const scopeRows = await manager.find(AgreementTemplate, {
                where: this.scopeWhere(entity),
                lock: { mode: 'pessimistic_write' },
            });
            const latestVersion = Math.max(0, ...scopeRows.map((row) => row.version ?? 0));
            for (const row of scopeRows) {
                if (row.status === 'PUBLISHED') {
                    row.status = 'ARCHIVED';
                    await manager.save(row);
                }
            }
            entity.status = 'PUBLISHED';
            entity.version = latestVersion + 1;
            entity.publishedAt = new Date();
            return manager.save(entity);
        });
        return this.mapper.toDto(published);
    }

    /** Yayındaki sürümü yayından kaldırır; kapsam varsa daha genel şablon devreye girer. */
    async archive(id: string): Promise<AgreementTemplateDTO> {
        const entity = await this.findOrThrow(this.repo.manager, id);
        if (entity.status !== 'PUBLISHED') {
            throw new ConflictException('Yalnızca yayındaki şablonlar arşivlenebilir.');
        }
        entity.status = 'ARCHIVED';
        return this.mapper.toDto(await this.repo.save(entity));
    }

    /** Satış bağlamına en özel şekilde uyan yayımlanmış şablonu döndürür. */
    async resolve(context: AgreementTemplateResolveDTO): Promise<AgreementTemplateDTO> {
        const key = typeof context?.key === 'string' ? context.key.trim().toUpperCase() : '';
        if (!KEY_PATTERN.test(key)) {
            throw new BadRequestException('AGREEMENT_TEMPLATE_KEY_REQUIRED');
        }
        const locale = (typeof context.locale === 'string' && context.locale.trim().toLowerCase()) || 'tr-tr';
        const candidates = await this.repo.find({ where: { key, locale, status: 'PUBLISHED' } });
        const best = candidates
            .map((template) => ({ template, score: agreementTemplateSpecificity(template, context) }))
            .filter(({ score }) => score >= 0)
            .sort((a, b) => b.score - a.score)[0];
        if (!best) {
            throw new NotFoundException('AGREEMENT_TEMPLATE_NOT_FOUND');
        }
        return this.mapper.toDto(best.template);
    }

    private scopeWhere(scope: AgreementTemplateScope): FindOptionsWhere<AgreementTemplate> {
        return {
            key: scope.key,
            locale: scope.locale,
            entityGroup: scope.entityGroup ?? IsNull(),
            entityName: scope.entityName ?? IsNull(),
            sellerAccountId: scope.sellerAccountId ?? IsNull(),
        };
    }

    private async findOrThrow(
        manager: EntityManager,
        id: string,
        lock = false,
    ): Promise<AgreementTemplate> {
        const entity = await manager.findOne(AgreementTemplate, {
            where: { id },
            ...(lock ? { lock: { mode: 'pessimistic_write' as const } } : {}),
        });
        if (!entity) {
            throw new NotFoundException('AGREEMENT_TEMPLATE_NOT_FOUND');
        }
        return entity;
    }

    private assertDraft(entity: AgreementTemplate): void {
        if (entity.status !== 'DRAFT') {
            throw new ConflictException(
                'Yayımlanmış veya arşivlenmiş şablonlar değiştirilemez; yeni bir taslak oluşturun.',
            );
        }
    }
}
