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
import { EntityManager, FindOptionsWhere, In, IsNull, Not, Repository } from 'typeorm';
import { AgreementTemplateMapper } from '../mapper/agreement-template.mapper';
import { TypeormSearchUtil } from './base/typeorm-search-util';

const KEY_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/;
const LOCALE_PATTERN = /^[a-z]{2}-[a-z]{2}$/;
const MAX_CONTENT_LENGTH = 1_000_000;
const STATUSES = ['DRAFT', 'IN_REVIEW', 'PUBLISHED', 'ARCHIVED'];
/** Bir satıcının arşivlenmemiş şablon sayısı sınırı (taslak/inceleme/yayın) */
export const MAX_SELLER_OPEN_AGREEMENT_TEMPLATES = 50;
const MAX_REVIEW_NOTE_LENGTH = 1000;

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
    forcedSellerAccountId?: string,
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
    // Satıcı kendi metnini yalnızca kendi hesabı için yazabilir; istekteki değer yok sayılır.
    const sellerAccountId = forcedSellerAccountId ?? optionalText(dto?.sellerAccountId, 'SELLER_ACCOUNT_ID', 64);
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

type AgreementTemplateProductScope = Pick<AgreementTemplate, 'entityGroup' | 'entityName'>;

/** `wide` kapsamındaki bir metin, `narrow` kapsamındaki tüm ürünlerde de geçerli mi? (aynı kapsam dahil) */
function coversProductScope(wide: AgreementTemplateProductScope, narrow: AgreementTemplateProductScope): boolean {
    return (wide.entityGroup == null || wide.entityGroup === narrow.entityGroup)
        && (wide.entityName == null || wide.entityName === narrow.entityName);
}

function sameProductScope(a: AgreementTemplateProductScope, b: AgreementTemplateProductScope): boolean {
    return coversProductScope(a, b) && coversProductScope(b, a);
}

/** Yalnızca satır sonu biçimi ve baştaki/sondaki boşluk farkları yok sayılır. */
function comparableText(value: string): string {
    return value.replace(/\r\n?/g, '\n').trim();
}

@Injectable()
export class AgreementTemplateService {
    constructor(
        @InjectRepository(AgreementTemplate)
        private readonly repo: Repository<AgreementTemplate>,
        private readonly mapper: AgreementTemplateMapper,
    ) {}

    /** Yönetici araması. Satıcıların incelemeye göndermediği taslaklar listelenmez. */
    async search(
        query: AgreementTemplateSearchDTO = {},
    ): Promise<SearchResult<AgreementTemplateDTO>> {
        const filter = this.searchFilter(query);
        if (filter.status && filter.status !== 'DRAFT') {
            return this.searchWhere(filter, query);
        }
        const platformDrafts: FindOptionsWhere<AgreementTemplate> = {
            ...filter,
            status: 'DRAFT',
            // Satıcı filtresiyle taslak aranırsa sonuç boş olmalıdır.
            sellerAccountId: filter.sellerAccountId ? In([]) : IsNull(),
        };
        return this.searchWhere(
            filter.status ? platformDrafts : [{ ...filter, status: Not('DRAFT') }, platformDrafts],
            query,
        );
    }

    private searchFilter(query: AgreementTemplateSearchDTO): FindOptionsWhere<AgreementTemplate> {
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
        return filter;
    }

    /** Satıcının kendi şablonları (tüm durumlar). */
    searchForSeller(
        sellerAccountId: string,
        query: AgreementTemplateSearchDTO = {},
    ): Promise<SearchResult<AgreementTemplateDTO>> {
        return this.searchWhere({ ...this.searchFilter(query), sellerAccountId }, query);
    }

    /** Satıcıların başlangıç olarak kopyalayabileceği, yayındaki platform metinleri. */
    searchPlatformTemplates(
        query: AgreementTemplateSearchDTO = {},
    ): Promise<SearchResult<AgreementTemplateDTO>> {
        return this.searchWhere({ status: 'PUBLISHED', sellerAccountId: IsNull() }, query);
    }

    private async searchWhere(
        filter: FindOptionsWhere<AgreementTemplate> | FindOptionsWhere<AgreementTemplate>[],
        query: AgreementTemplateSearchDTO,
    ): Promise<SearchResult<AgreementTemplateDTO>> {
        const result = await TypeormSearchUtil.modelSearch(
            this.repo,
            Math.min(Number(query.size) || 20, 100),
            Number(query.page) || 0,
            { key: 'asc', updatedAt: 'desc' },
            [],
            ...(Array.isArray(filter) ? filter : [filter]),
        );
        return result.map((entity) => this.mapper.toDto(entity));
    }

    async getById(id: string): Promise<AgreementTemplateDTO> {
        return this.mapper.toDto(await this.findForAdmin(this.repo.manager, id));
    }

    async createDraft(dto: AgreementTemplateDTO): Promise<AgreementTemplateDTO> {
        const entity = this.repo.create({
            ...this.normalizePlatformInput(dto),
            status: 'DRAFT',
            version: null,
            publishedAt: null,
        });
        return this.mapper.toDto(await this.repo.save(entity));
    }

    async updateDraft(id: string, dto: AgreementTemplateDTO): Promise<AgreementTemplateDTO> {
        const entity = await this.findForAdmin(this.repo.manager, id);
        this.assertDraft(entity);
        Object.assign(entity, this.normalizePlatformInput(dto));
        return this.mapper.toDto(await this.repo.save(entity));
    }

    async removeDraft(id: string): Promise<void> {
        const entity = await this.findForAdmin(this.repo.manager, id);
        this.assertDraft(entity);
        await this.repo.remove(entity);
    }

    /** Var olan bir platform sürümünün içeriğinden yeni bir taslak oluşturur. */
    async copyToDraft(id: string): Promise<AgreementTemplateDTO> {
        const source = await this.findForAdmin(this.repo.manager, id);
        if (source.sellerAccountId != null) {
            throw new ConflictException('Satıcı metnini yalnızca satıcı düzenleyebilir; notla geri gönderebilirsiniz.');
        }
        const draft = this.repo.create({
            key: source.key,
            title: source.title,
            locale: source.locale,
            entityGroup: source.entityGroup,
            entityName: source.entityName,
            sellerAccountId: null,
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
     * eşzamanlı yayınlar aynı sürüm numarasını alamaz. Satıcı metni ancak satıcı onu
     * incelemeye gönderdiyse yayımlanabilir.
     */
    async publish(id: string): Promise<AgreementTemplateDTO> {
        const published = await this.repo.manager.transaction(async (manager) => {
            const entity = await this.findForAdmin(manager, id, true);
            if (entity.status !== 'DRAFT' && entity.status !== 'IN_REVIEW') {
                this.assertDraft(entity);
            }
            this.assertKnownPlaceholders(entity.content);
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
            entity.reviewNote = null;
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

    /** Yönetici, incelemedeki satıcı metnini bir notla taslağa geri gönderir. */
    async reject(id: string, note?: unknown): Promise<AgreementTemplateDTO> {
        const entity = await this.findOrThrow(this.repo.manager, id);
        if (entity.status !== 'IN_REVIEW') {
            throw new ConflictException('Yalnızca incelemedeki şablonlar geri gönderilebilir.');
        }
        entity.status = 'DRAFT';
        entity.submittedAt = null;
        entity.reviewNote = optionalText(note, 'REVIEW_NOTE', MAX_REVIEW_NOTE_LENGTH);
        return this.mapper.toDto(await this.repo.save(entity));
    }

    // --- Satıcının kendi hesabı için yazdığı metinler -------------------------------
    // Tüm işlemler şablonun bu satıcıya ait olduğunu doğrular; başkasınınki "yok" sayılır.
    // Satıcı yayımlayamaz: taslağı incelemeye gönderir, yönetici yayımlar.

    async getForSeller(sellerAccountId: string, id: string): Promise<AgreementTemplateDTO> {
        return this.mapper.toDto(await this.findSellerTemplate(sellerAccountId, id));
    }

    async createSellerDraft(sellerAccountId: string, dto: AgreementTemplateDTO): Promise<AgreementTemplateDTO> {
        // Satıcı ürün kapsamı seçmez; elle yazılan bir kapsam hiçbir ürünle eşleşmeyebilir.
        const input = normalizeAgreementTemplateInput(
            { ...dto, entityGroup: null, entityName: null }, sellerAccountId,
        );
        await this.assertSellerLimit(sellerAccountId);
        const entity = this.repo.create({
            ...input,
            status: 'DRAFT',
            version: null,
            publishedAt: null,
            submittedAt: null,
            reviewNote: null,
        });
        return this.mapper.toDto(await this.repo.save(entity));
    }

    async updateSellerDraft(
        sellerAccountId: string,
        id: string,
        dto: AgreementTemplateDTO,
    ): Promise<AgreementTemplateDTO> {
        const entity = await this.findSellerTemplate(sellerAccountId, id);
        this.assertDraft(entity);
        Object.assign(entity, normalizeAgreementTemplateInput(
            { ...dto, entityGroup: entity.entityGroup, entityName: entity.entityName }, sellerAccountId,
        ));
        return this.mapper.toDto(await this.repo.save(entity));
    }

    async removeSellerDraft(sellerAccountId: string, id: string): Promise<void> {
        const entity = await this.findSellerTemplate(sellerAccountId, id);
        this.assertDraft(entity);
        await this.repo.remove(entity);
    }

    /**
     * Taslağı incelemeye gönderir. Metin yayındaki platform metniyle aynıysa inceleme gerekmez:
     * taslak yayımlanmadan arşivlenir ve satıcı platform metnini (sonraki güncellemeleriyle)
     * kullanır. Bu durumda dönen kaydın durumu `ARCHIVED` olur.
     */
    async submitForReview(sellerAccountId: string, id: string): Promise<AgreementTemplateDTO> {
        const submitted = await this.repo.manager.transaction(async (manager) => {
            const entity = await this.findSellerTemplate(sellerAccountId, id, manager, true);
            this.assertDraft(entity);
            this.assertKnownPlaceholders(entity.content);
            entity.reviewNote = null;
            const replaced = await this.findTextsReplacedByPlatform(manager, entity);
            if (replaced) {
                for (const row of replaced) {
                    row.status = 'ARCHIVED';
                    await manager.save(row);
                }
                entity.status = 'ARCHIVED';
            } else {
                entity.status = 'IN_REVIEW';
                entity.submittedAt = new Date();
            }
            return manager.save(entity);
        });
        return this.mapper.toDto(submitted);
    }

    /**
     * Taslak bir platform metniyle aynıysa, platform metnine dönmek için arşivlenecek yayındaki
     * satıcı metinlerini döndürür. Aynı metin yoksa veya satıcının başka bir metni platform
     * metnini gölgelemeye devam edecekse `null` döner ve normal inceleme yapılır.
     */
    private async findTextsReplacedByPlatform(
        manager: EntityManager,
        draft: AgreementTemplate,
    ): Promise<AgreementTemplate[] | null> {
        const published = await manager.find(AgreementTemplate, {
            where: { key: draft.key, locale: draft.locale, status: 'PUBLISHED' },
        });
        const matches = published.filter((row) => row.sellerAccountId == null
            && coversProductScope(draft, row)
            && comparableText(row.title) === comparableText(draft.title)
            && comparableText(row.content) === comparableText(draft.content));
        const platform = matches.find((row) => sameProductScope(row, draft)) ?? matches[0];
        if (!platform) {
            return null;
        }
        const own = published.filter((row) => row.sellerAccountId === draft.sellerAccountId);
        // Platform metni daha dar kapsamlıysa satıcının geniş kapsamlı metni kaldırılmaz.
        const replaced = sameProductScope(platform, draft) ? own.filter((row) => sameProductScope(row, draft)) : [];
        const stillShadowed = own.some((row) => !replaced.includes(row) && coversProductScope(row, platform));
        return stillShadowed ? null : replaced;
    }

    async withdrawReview(sellerAccountId: string, id: string): Promise<AgreementTemplateDTO> {
        const entity = await this.findSellerTemplate(sellerAccountId, id);
        if (entity.status !== 'IN_REVIEW') {
            throw new ConflictException('Yalnızca incelemedeki şablonlar geri çekilebilir.');
        }
        entity.status = 'DRAFT';
        entity.submittedAt = null;
        return this.mapper.toDto(await this.repo.save(entity));
    }

    async archiveForSeller(sellerAccountId: string, id: string): Promise<AgreementTemplateDTO> {
        await this.findSellerTemplate(sellerAccountId, id);
        return this.archive(id);
    }

    /**
     * Satıcının bu metin türü ve dildeki yayında olan kendi metinlerini kaldırır; satışlarında
     * yeniden platformun (yönetici onaylı) varsayılan metni kullanılır. Bu yüzden onay gerekmez.
     */
    async useDefaultForSeller(sellerAccountId: string, key: unknown, locale: unknown): Promise<number> {
        const normalizedKey = typeof key === 'string' ? key.trim().toUpperCase() : '';
        const normalizedLocale = (typeof locale === 'string' && locale.trim().toLowerCase()) || 'tr-tr';
        if (!sellerAccountId || !KEY_PATTERN.test(normalizedKey) || !LOCALE_PATTERN.test(normalizedLocale)) {
            throw new BadRequestException('AGREEMENT_TEMPLATE_KEY_REQUIRED');
        }
        const published = await this.repo.find({
            where: { sellerAccountId, key: normalizedKey, locale: normalizedLocale, status: 'PUBLISHED' },
        });
        for (const template of published) {
            template.status = 'ARCHIVED';
        }
        await this.repo.save(published);
        return published.length;
    }

    /**
     * Satıcının kendi şablonundan veya yayındaki bir platform metninden, satıcının
     * hesabına ait yeni bir taslak oluşturur.
     */
    async copyForSeller(sellerAccountId: string, id: string): Promise<AgreementTemplateDTO> {
        const source = await this.findOrThrow(this.repo.manager, id);
        const isPlatformText = source.sellerAccountId == null && source.status === 'PUBLISHED';
        if (source.sellerAccountId !== sellerAccountId && !isPlatformText) {
            throw new NotFoundException('AGREEMENT_TEMPLATE_NOT_FOUND');
        }
        await this.assertSellerLimit(sellerAccountId);
        const draft = this.repo.create({
            key: source.key,
            title: source.title,
            locale: source.locale,
            entityGroup: source.entityGroup,
            entityName: source.entityName,
            sellerAccountId,
            content: source.content,
            status: 'DRAFT',
            version: null,
            publishedAt: null,
            submittedAt: null,
            reviewNote: null,
        });
        return this.mapper.toDto(await this.repo.save(draft));
    }

    /** Yönetici ekranı platform metni yazar; satıcı metnini satıcı kendi hesabından yazar. */
    private normalizePlatformInput(dto: AgreementTemplateDTO): ReturnType<typeof normalizeAgreementTemplateInput> {
        const input = normalizeAgreementTemplateInput(dto);
        if (input.sellerAccountId) {
            throw new BadRequestException('Satıcı metnini yalnızca satıcı kendi hesabından yazabilir.');
        }
        return input;
    }

    /** Satıcının incelemeye göndermediği taslak yönetici için "yok" sayılır. */
    private async findForAdmin(manager: EntityManager, id: string, lock = false): Promise<AgreementTemplate> {
        const entity = await this.findOrThrow(manager, id, lock);
        if (entity.sellerAccountId != null && entity.status === 'DRAFT') {
            throw new NotFoundException('AGREEMENT_TEMPLATE_NOT_FOUND');
        }
        return entity;
    }

    private async findSellerTemplate(
        sellerAccountId: string,
        id: string,
        manager: EntityManager = this.repo.manager,
        lock = false,
    ): Promise<AgreementTemplate> {
        const entity = await this.findOrThrow(manager, id, lock);
        if (!sellerAccountId || entity.sellerAccountId !== sellerAccountId) {
            throw new NotFoundException('AGREEMENT_TEMPLATE_NOT_FOUND');
        }
        return entity;
    }

    private async assertSellerLimit(sellerAccountId: string): Promise<void> {
        const open = await this.repo.count({
            where: { sellerAccountId, status: Not('ARCHIVED') },
        });
        if (open >= MAX_SELLER_OPEN_AGREEMENT_TEMPLATES) {
            throw new BadRequestException(
                `En fazla ${MAX_SELLER_OPEN_AGREEMENT_TEMPLATES} açık şablon olabilir; kullanılmayan taslakları silin.`,
            );
        }
    }

    private assertKnownPlaceholders(content: string): void {
        const unknown = findUnknownAgreementTemplatePlaceholders(content);
        if (unknown.length) {
            throw new BadRequestException(
                `Tanımsız yer tutucular: ${unknown.map((key) => `{{${key}}}`).join(', ')}`,
            );
        }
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
        if (entity.status === 'IN_REVIEW') {
            throw new ConflictException(
                'İncelemedeki şablon değiştirilemez; önce geri çekilmeli veya yönetici tarafından geri gönderilmelidir.',
            );
        }
        if (entity.status !== 'DRAFT') {
            throw new ConflictException(
                'Yayımlanmış veya arşivlenmiş şablonlar değiştirilemez; yeni bir taslak oluşturun.',
            );
        }
    }
}
