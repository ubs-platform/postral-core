import {
    BadRequestException,
    ConflictException,
    Injectable,
    NotFoundException,
    UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { AgreementPresentation, AgreementTemplate, PaymentAgreement } from '@tk-postral/postral-entities';
import {
    AccountAddressDto,
    AccountDTO,
    AgreementAcceptanceAuditDTO,
    AgreementAcceptanceDTO,
    AgreementContextDTO,
    AgreementPresentationDTO,
    AgreementRenderRequestDTO,
    PaymentAgreementDTO,
    PaymentInitDTO,
    PaymentItemDTO,
    PaymentItemInputDto,
    RenderedAgreementDTO,
    fillAgreementTemplate,
} from '@tk-postral/payment-common';
import { UserAuthBackendDTO } from '@ubs-platform/users-common';
import { createHash } from 'crypto';
import { EntityManager, In, IsNull, Repository } from 'typeorm';
import { ClientInfo } from '../util/client-info.util';
import { CryptionUtil } from '../util/cryption-util';
import { PostralConstants } from '../util/consts';
import { AccountService } from './account.service';
import { AddressService } from './address.service';
import { AuthUtilService } from './auth-util.service';
import { agreementTemplateSpecificity } from './agreement-template.service';
import { OrderCalculationService } from './order-calculation.service';
import { PaymentChannelConfigService } from './payment-channel-config.service';

const LOCALE_PATTERN = /^[a-z]{2}-[a-z]{2}$/;
const MAX_LABEL_LENGTH = 100;
const MAX_LABEL_COUNT = 20;
/** Gösterilen metinlerin onaylanıp ödemenin başlatılabileceği süre */
export const AGREEMENT_PRESENTATION_TTL_MS = 30 * 60 * 1000;
export const POSTRAL_ADMIN_ROLES = ['ADMIN', 'POSTRAL-ADMIN'];

export function isPostralAdmin(user?: UserAuthBackendDTO | null): boolean {
    return !!user?.roles?.some((role) => POSTRAL_ADMIN_ROLES.includes(role));
}

export interface AgreementRenderInput {
    items: PaymentItemInputDto[];
    customerAccountId: string;
    currency: string;
    saleMode?: string;
    context?: AgreementContextDTO;
}

export function agreementContentHash(templateId: string, content: string): string {
    return createHash('sha256').update(`${templateId}\n${content}`, 'utf8').digest('hex');
}

/**
 * Bir satışın kimliği: kalemler (not hariç), para birimi, satış modu ve alıcı hesabı.
 * Gösterilen metinlerin aynı satış için onaylandığını doğrulamak için kullanılır.
 */
export function agreementSaleHash(sale: {
    items: PaymentItemInputDto[];
    currency: string;
    saleMode?: string;
    customerAccountId: string;
}): string {
    const items = (sale.items ?? [])
        .map((item) => JSON.stringify([
            item.itemId ?? '', item.entityGroup ?? '', item.entityName ?? '', item.entityId ?? '',
            item.variation ?? '', item.unit ?? '', Number(item.quantity) || 0,
        ]))
        .sort();
    const canonical = JSON.stringify([
        sale.customerAccountId ?? '',
        (sale.currency ?? '').trim().toUpperCase(),
        sale.saleMode?.trim() || 'DEFAULT',
        items,
    ]);
    return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function conflict(code: string, message: string): ConflictException {
    return new ConflictException({ code, message });
}

export function formatAgreementAddress(address?: AccountAddressDto | null): string {
    if (!address) {
        return '';
    }
    return [
        [address.streetName, address.buildingNumber && `No: ${address.buildingNumber}`].filter(Boolean).join(' '),
        address.additionalStreetName,
        address.district,
        address.citySubdivisionName,
        [address.postalZone, address.cityName].filter(Boolean).join(' '),
        address.countryReadName || address.country,
    ].map((part) => part?.trim()).filter(Boolean).join(', ');
}

function intlLocale(locale: string): string {
    const [language, region] = locale.split('-');
    return `${language}-${(region ?? language).toUpperCase()}`;
}

function normalizeLocale(locale: unknown): string {
    const value = typeof locale === 'string' ? locale.trim().toLowerCase() : '';
    return LOCALE_PATTERN.test(value) ? value : 'tr-tr';
}

function normalizeContext(context?: AgreementContextDTO | null): AgreementContextDTO {
    const channel = typeof context?.paymentChannelId === 'string' ? context.paymentChannelId.trim() : '';
    const labels = Object.entries(context?.variationLabels ?? {})
        .filter(([key, value]) => typeof key === 'string' && typeof value === 'string')
        .slice(0, MAX_LABEL_COUNT)
        .map(([key, value]): [string, string] => [key.slice(0, MAX_LABEL_LENGTH), value.trim().slice(0, MAX_LABEL_LENGTH)]);
    return {
        locale: normalizeLocale(context?.locale),
        ...(channel ? { paymentChannelId: channel.slice(0, 64) } : {}),
        ...(labels.length ? { variationLabels: Object.fromEntries(labels) } : {}),
    };
}

function variationLabel(variation: string, labels: unknown): string {
    const label = (labels as Record<string, unknown> | undefined)?.[variation];
    return typeof label === 'string' && label.trim() ? label.trim().slice(0, MAX_LABEL_LENGTH) : variation;
}

interface ItemGroup {
    sellerAccountId: string | null;
    entityGroup?: string;
    entityName?: string;
    items: PaymentItemDTO[];
}

/**
 * Yayımlanmış satış metni şablonlarını bir satışa özel doldurur, ödeme başlatılırken
 * alıcının onayladığı metinleri doğrular ve onaylanan kopyaları ödemeye bağlar.
 */
@Injectable()
export class AgreementRenderService {
    /** Testlerde sabitlenebilsin diye ayrı tutulur. */
    now: () => Date = () => new Date();

    constructor(
        @InjectRepository(AgreementTemplate)
        private readonly templates: Repository<AgreementTemplate>,
        @InjectRepository(PaymentAgreement)
        private readonly paymentAgreements: Repository<PaymentAgreement>,
        @InjectRepository(AgreementPresentation)
        private readonly presentations: Repository<AgreementPresentation>,
        private readonly calculation: OrderCalculationService,
        private readonly accounts: AccountService,
        private readonly addresses: AddressService,
        private readonly channels: PaymentChannelConfigService,
        private readonly authUtil: AuthUtilService,
        private readonly cryption: CryptionUtil,
    ) {}

    /**
     * Satışa uyan metinleri doldurur ve kime, ne zaman, nereden gösterildiğini kaydeder.
     * Alıcı hesabı kullanıcıya ait değilse kişisel bilgileri içeren metin üretilmez.
     */
    async present(
        request: AgreementRenderRequestDTO,
        user: UserAuthBackendDTO,
        client: ClientInfo = {},
    ): Promise<AgreementPresentationDTO> {
        if (!request?.customerAccountId || !Array.isArray(request.items) || !request.items.length) {
            throw new BadRequestException('AGREEMENT_RENDER_REQUIRES_ITEMS_AND_ACCOUNT');
        }
        const account = await this.accounts.findAccountForAuthorization(request.customerAccountId);
        if (account.isExternal) {
            throw new UnauthorizedException('External accounts cannot be used for checkout agreements.');
        }
        // Yöneticiler (ör. satış simülasyonu) her hesabın bilgisini zaten görebilir.
        if (!isPostralAdmin(user)) {
            await this.authUtil.checkUserEntityOwnership(
                'GETID', user, { id: request.customerAccountId }, undefined,
                PostralConstants.ENTITY_NAME_ACCOUNT, 'account',
            );
        }
        const { items, customerAccountId, currency, saleMode, ...rawContext } = request;
        const context = normalizeContext(rawContext);
        const documents = await this.render({ items, customerAccountId, currency, saleMode, context });
        const presentedAt = this.now();
        const saved = await this.presentations.save(Object.assign(new AgreementPresentation(), {
            userId: user.id,
            customerAccountId,
            saleHash: agreementSaleHash({ items, currency, saleMode, customerAccountId }),
            context: JSON.stringify(context),
            documents: JSON.stringify(documents.map(({ templateId, contentHash }) => ({ templateId, contentHash }))),
            presentedAt,
            presentedIp: this.encrypt(client.ipAddress),
            presentedUserAgent: client.userAgent ?? null,
            expiresAt: new Date(presentedAt.getTime() + AGREEMENT_PRESENTATION_TTL_MS),
        }));
        return { id: saved.id, expiresAt: saved.expiresAt, documents };
    }

    /** Alıcının "Onaylıyorum" anını kaydeder. İlk onay geçerlidir; tekrar çağrı onu döndürür. */
    async accept(
        presentationId: string,
        user: UserAuthBackendDTO,
        client: ClientInfo = {},
    ): Promise<AgreementAcceptanceDTO> {
        const presentation = await this.findOwnPresentation(presentationId, user);
        if (presentation.consumedAt) {
            throw conflict('SALES_AGREEMENT_ALREADY_USED', 'Bu sözleşme onayı başka bir ödemede kullanıldı.');
        }
        if (presentation.acceptedAt) {
            return { presentationId: presentation.id, acceptedAt: presentation.acceptedAt };
        }
        const acceptedAt = this.now();
        if (presentation.expiresAt.getTime() <= acceptedAt.getTime()) {
            throw conflict('SALES_AGREEMENT_EXPIRED', 'Sözleşme metinlerinin onay süresi doldu. Lütfen metinleri tekrar açıp onaylayınız.');
        }
        await this.presentations.update(
            { id: presentation.id, acceptedAt: IsNull() },
            { acceptedAt, acceptedIp: this.encrypt(client.ipAddress), acceptedUserAgent: client.userAgent ?? null },
        );
        const stored = await this.presentations.findOne({ where: { id: presentation.id } });
        return { presentationId: presentation.id, acceptedAt: stored?.acceptedAt ?? acceptedAt };
    }

    async render(input: AgreementRenderInput): Promise<RenderedAgreementDTO[]> {
        const context = normalizeContext(input.context);
        const locale = context.locale ?? 'tr-tr';
        const published = await this.templates.find({ where: { locale, status: 'PUBLISHED' } });
        if (!published.length) {
            return [];
        }

        const calculation = await this.calculation.calculateTotalAmount({
            items: input.items,
            saleMode: input.saleMode?.trim() || 'DEFAULT',
            currency: input.currency,
        });
        const groups = this.groupItems(calculation.items);
        const buyer = await this.accounts.fetchOne(input.customerAccountId);
        if (!buyer) {
            throw new NotFoundException('Customer account not found');
        }
        const buyerAddress = await this.findAddress(buyer.defaultAddressId);
        const channelName = await this.findChannelName(context.paymentChannelId);
        const formatLocale = intlLocale(locale);
        const money = new Intl.NumberFormat(formatLocale, { style: 'currency', currency: input.currency });
        const orderDate = new Intl.DateTimeFormat(formatLocale, {
            timeZone: 'Europe/Istanbul', day: '2-digit', month: '2-digit', year: 'numeric',
        }).format(this.now());
        const keys = [...new Set(published.map((template) => template.key))].sort();

        const rendered: RenderedAgreementDTO[] = [];
        for (const group of groups) {
            const seller = group.sellerAccountId
                ? await this.accounts.fetchOne(group.sellerAccountId).catch(() => null)
                : null;
            const sellerAddress = await this.findAddress(seller?.defaultAddressId);
            const values = {
                ...this.sellerValues(seller, sellerAddress),
                aliciAdi: buyer.name,
                aliciAdres: formatAgreementAddress(buyerAddress),
                aliciEposta: buyer.emailAddress,
                aliciTelefon: buyer.phone,
                urunAdi: group.items.map((item) => item.name).join(', '),
                varyant: [...new Set(group.items.map((item) => variationLabel(item.variation, context.variationLabels)))].join(', '),
                adet: String(group.items.reduce((sum, item) => sum + (item.quantity || 0), 0)),
                toplamTutar: money.format(group.items.reduce((sum, item) => sum + (item.totalAmount || 0), 0)),
                vergiTutari: money.format(group.items.reduce((sum, item) => sum + (item.taxAmount || 0), 0)),
                odemeYontemi: channelName ?? 'Ödeme adımında seçilen yöntem',
                siparisTarihi: orderDate,
            };
            const scope = {
                key: '',
                entityGroup: group.entityGroup,
                entityName: group.entityName,
                sellerAccountId: group.sellerAccountId ?? undefined,
            };
            for (const key of keys) {
                const template = published
                    .filter((candidate) => candidate.key === key)
                    .map((candidate) => ({ candidate, score: agreementTemplateSpecificity(candidate, scope) }))
                    .filter(({ score }) => score >= 0)
                    .sort((a, b) => b.score - a.score)[0]?.candidate;
                if (!template) {
                    continue;
                }
                const content = fillAgreementTemplate(template.content, values);
                rendered.push({
                    templateId: template.id,
                    key: template.key,
                    title: template.title,
                    version: template.version ?? 0,
                    locale,
                    sellerAccountId: group.sellerAccountId,
                    content,
                    contentHash: agreementContentHash(template.id, content),
                });
            }
        }
        return rendered;
    }

    /**
     * PURCHASE ödemelerinde, satışa uyan her metnin ödemeyi başlatan kullanıcıya gösterilip
     * onu tarafından aynen onaylandığını doğrular ve kaydedilecek kopyaları (henüz paymentId
     * olmadan) döndürür. Gösterim, ödemeyle aynı işlemde {@link consumePresentation} ile
     * kullanılmış sayılmalıdır.
     */
    async prepareAcceptedAgreements(
        pdto: PaymentInitDTO,
        user?: UserAuthBackendDTO | null,
    ): Promise<PaymentAgreement[]> {
        if (pdto.type !== 'PURCHASE' || !pdto.items?.length) {
            return [];
        }
        const presentationId = typeof pdto.agreementPresentationId === 'string' ? pdto.agreementPresentationId : '';
        const presentation = presentationId && user?.id
            ? await this.presentations.findOne({ where: { id: presentationId } })
            : null;
        const context = presentation ? normalizeContext(JSON.parse(presentation.context)) : normalizeContext({});
        const rendered = await this.render({
            items: pdto.items,
            customerAccountId: pdto.customerAccountId,
            currency: pdto.currency,
            saleMode: pdto.saleMode,
            context,
        });
        if (!rendered.length) {
            return [];
        }
        if (!presentation || presentation.userId !== user?.id || !presentation.acceptedAt) {
            throw conflict('SALES_AGREEMENTS_NOT_ACCEPTED',
                `"${rendered[0].title}" onaylanmadan ödeme başlatılamaz.`);
        }
        if (presentation.consumedAt) {
            throw conflict('SALES_AGREEMENT_ALREADY_USED', 'Bu sözleşme onayı başka bir ödemede kullanıldı.');
        }
        if (presentation.expiresAt.getTime() <= this.now().getTime()) {
            throw conflict('SALES_AGREEMENT_EXPIRED', 'Sözleşme metinlerinin onay süresi doldu. Lütfen metinleri tekrar açıp onaylayınız.');
        }
        const changed = conflict('SALES_AGREEMENT_CHANGED',
            'Sözleşme metinleri onayladığınızdan bu yana değişti. Lütfen metinleri tekrar okuyup onaylayınız.');
        if (presentation.customerAccountId !== pdto.customerAccountId || presentation.saleHash !== agreementSaleHash(pdto)) {
            throw changed;
        }
        const shown = new Set((JSON.parse(presentation.documents) as { templateId: string; contentHash: string }[])
            .map((document) => `${document.templateId}:${document.contentHash}`));
        if (shown.size !== rendered.length || rendered.some((document) => !shown.has(`${document.templateId}:${document.contentHash}`))) {
            throw changed;
        }
        return rendered.map((document) => Object.assign(new PaymentAgreement(), {
            templateId: document.templateId,
            key: document.key,
            title: document.title,
            templateVersion: document.version,
            locale: document.locale,
            sellerAccountId: document.sellerAccountId ?? null,
            content: this.cryption.encryptWithConfig(document.content) ?? document.content,
            contentHash: document.contentHash,
            acceptedAt: presentation.acceptedAt,
            presentationId: presentation.id,
            userId: presentation.userId,
        }));
    }

    /** Gösterimi ödemeye bağlar; aynı gösterimle ikinci bir ödeme açılamaz. */
    async consumePresentation(manager: EntityManager, presentationId: string, paymentId: string): Promise<void> {
        const result = await manager.update(
            AgreementPresentation,
            { id: presentationId, consumedAt: IsNull() },
            { consumedAt: this.now(), paymentId },
        );
        if (result.affected !== 1) {
            throw conflict('SALES_AGREEMENT_ALREADY_USED', 'Bu sözleşme onayı başka bir ödemede kullanıldı.');
        }
    }

    async findForPayment(
        payment: { id: string; customerAccountId?: string; items?: { sellerAccountId?: string }[] },
        user: UserAuthBackendDTO,
    ): Promise<PaymentAgreementDTO[]> {
        const admin = isPostralAdmin(user);
        if (!admin) {
            const accountIds = new Set(await this.authUtil.fetchUserAccountIds(user.id));
            const related = [payment.customerAccountId, ...(payment.items ?? []).map((item) => item.sellerAccountId)];
            if (!related.some((id) => id && accountIds.has(id))) {
                throw new UnauthorizedException('User cannot view agreements of this payment');
            }
        }
        const rows = await this.paymentAgreements.find({
            where: { paymentId: payment.id },
            order: { key: 'ASC', createdAt: 'ASC' },
        });
        const audits = admin ? await this.findAudits(rows) : new Map<string, AgreementAcceptanceAuditDTO>();
        return rows.map((row) => ({
            id: row.id,
            paymentId: row.paymentId,
            templateId: row.templateId,
            key: row.key,
            title: row.title,
            templateVersion: row.templateVersion,
            locale: row.locale,
            sellerAccountId: row.sellerAccountId,
            content: this.cryption.decryptWithConfig(row.content, 'USE_DEFAULT') ?? '',
            contentHash: row.contentHash,
            acceptedAt: row.acceptedAt,
            audit: (row.presentationId && audits.get(row.presentationId)) || null,
        }));
    }

    private async findAudits(rows: PaymentAgreement[]): Promise<Map<string, AgreementAcceptanceAuditDTO>> {
        const ids = [...new Set(rows.map((row) => row.presentationId).filter((id): id is string => !!id))];
        if (!ids.length) {
            return new Map();
        }
        const presentations = await this.presentations.find({ where: { id: In(ids) } });
        return new Map(presentations.map((presentation) => [presentation.id, {
            presentationId: presentation.id,
            userId: presentation.userId,
            presentedAt: presentation.presentedAt,
            acceptedAt: presentation.acceptedAt as Date,
            ipAddress: this.decrypt(presentation.acceptedIp),
            userAgent: presentation.acceptedUserAgent,
        }]));
    }

    private async findOwnPresentation(id: string, user: UserAuthBackendDTO): Promise<AgreementPresentation> {
        const presentation = typeof id === 'string' && id
            ? await this.presentations.findOne({ where: { id } })
            : null;
        // Başkasının gösterimi "yok" gibi davranır; varlığı sızdırılmaz.
        if (!presentation || presentation.userId !== user?.id) {
            throw new NotFoundException('AGREEMENT_PRESENTATION_NOT_FOUND');
        }
        return presentation;
    }

    private encrypt(value?: string | null): string | null {
        if (!value) {
            return null;
        }
        return this.cryption.encryptWithConfig(value) ?? value;
    }

    private decrypt(value?: string | null): string | null {
        if (!value) {
            return null;
        }
        return this.cryption.decryptWithConfig(value, 'USE_DEFAULT') ?? null;
    }

    private sellerValues(seller: AccountDTO | null, address?: AccountAddressDto | null) {
        return {
            saticiUnvan: seller?.name,
            saticiAdres: formatAgreementAddress(address),
            saticiVergiDairesi: seller?.taxOffice,
            // Bireysel satıcıda legalIdentity TCKN'dir; metne yazılmaz.
            saticiVergiNo: seller?.type === 'COMMERCIAL' ? seller.legalIdentity : undefined,
            saticiEposta: seller?.emailAddress,
            saticiTelefon: seller?.phone,
        };
    }

    private groupItems(items: PaymentItemDTO[]): ItemGroup[] {
        const groups = new Map<string, ItemGroup>();
        for (const item of items) {
            const sellerAccountId = item.sellerAccountId ?? null;
            const groupKey = JSON.stringify([sellerAccountId, item.entityGroup ?? null, item.entityName ?? null]);
            const group = groups.get(groupKey) ?? {
                sellerAccountId, entityGroup: item.entityGroup, entityName: item.entityName, items: [],
            };
            group.items.push(item);
            groups.set(groupKey, group);
        }
        return [...groups.values()];
    }

    private async findAddress(id?: string | null): Promise<AccountAddressDto | null> {
        if (!id) {
            return null;
        }
        return this.addresses.fetchOne(id).catch(() => null);
    }

    private async findChannelName(channelId?: string): Promise<string | undefined> {
        if (typeof channelId !== 'string' || !channelId.trim()) {
            return undefined;
        }
        const result = await this.channels.fetchAll({ channelId: channelId.trim(), page: 0, size: 1 });
        return result.content?.[0]?.name;
    }
}
