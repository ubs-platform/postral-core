import {
    BadRequestException,
    ConflictException,
    Injectable,
    NotFoundException,
    UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { AgreementTemplate, PaymentAgreement } from '@tk-postral/postral-entities';
import {
    AccountAddressDto,
    AccountDTO,
    AgreementContextDTO,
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
import { Repository } from 'typeorm';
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
        private readonly calculation: OrderCalculationService,
        private readonly accounts: AccountService,
        private readonly addresses: AddressService,
        private readonly channels: PaymentChannelConfigService,
        private readonly authUtil: AuthUtilService,
        private readonly cryption: CryptionUtil,
    ) {}

    /** Alıcı hesabı kullanıcıya ait değilse kişisel bilgileri içeren metin üretilmez. */
    async renderForUser(
        request: AgreementRenderRequestDTO,
        user: UserAuthBackendDTO,
    ): Promise<RenderedAgreementDTO[]> {
        if (!request?.customerAccountId || !Array.isArray(request.items) || !request.items.length) {
            throw new BadRequestException('AGREEMENT_RENDER_REQUIRES_ITEMS_AND_ACCOUNT');
        }
        const account = await this.accounts.findAccountForAuthorization(request.customerAccountId);
        if (account.isExternal) {
            throw new UnauthorizedException('External accounts cannot be used for checkout agreements.');
        }
        await this.authUtil.checkUserEntityOwnership(
            'GETID', user, { id: request.customerAccountId }, undefined,
            PostralConstants.ENTITY_NAME_ACCOUNT, 'account',
        );
        const { items, customerAccountId, currency, saleMode, ...context } = request;
        return this.render({ items, customerAccountId, currency, saleMode, context });
    }

    async render(input: AgreementRenderInput): Promise<RenderedAgreementDTO[]> {
        const context = input.context ?? {};
        const locale = normalizeLocale(context.locale);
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
     * PURCHASE ödemelerinde, satışa uyan her metnin alıcı tarafından aynen onaylandığını
     * doğrular ve kaydedilecek kopyaları (henüz paymentId olmadan) döndürür.
     */
    async prepareAcceptedAgreements(pdto: PaymentInitDTO): Promise<PaymentAgreement[]> {
        if (pdto.type !== 'PURCHASE' || !pdto.items?.length) {
            return [];
        }
        const rendered = await this.render({
            items: pdto.items,
            customerAccountId: pdto.customerAccountId,
            currency: pdto.currency,
            saleMode: pdto.saleMode,
            context: pdto.agreementContext,
        });
        const accepted = Array.isArray(pdto.agreements) ? pdto.agreements : [];
        const acceptedAt = this.now();
        return rendered.map((document) => {
            const forTemplate = accepted.filter((item) => item?.templateId === document.templateId);
            if (!forTemplate.length) {
                throw new ConflictException({
                    code: 'SALES_AGREEMENTS_NOT_ACCEPTED',
                    message: `"${document.title}" onaylanmadan ödeme başlatılamaz.`,
                });
            }
            if (!forTemplate.some((item) => item.contentHash === document.contentHash)) {
                throw new ConflictException({
                    code: 'SALES_AGREEMENT_CHANGED',
                    message: `"${document.title}" metni onayladığınızdan bu yana değişti. Lütfen metni tekrar okuyup onaylayınız.`,
                });
            }
            return Object.assign(new PaymentAgreement(), {
                templateId: document.templateId,
                key: document.key,
                title: document.title,
                templateVersion: document.version,
                locale: document.locale,
                sellerAccountId: document.sellerAccountId ?? null,
                content: this.cryption.encryptWithConfig(document.content) ?? document.content,
                contentHash: document.contentHash,
                acceptedAt,
            });
        });
    }

    async findForPayment(
        payment: { id: string; customerAccountId?: string; items?: { sellerAccountId?: string }[] },
        user: UserAuthBackendDTO,
    ): Promise<PaymentAgreementDTO[]> {
        if (!user?.roles?.includes('ADMIN')) {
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
        }));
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
