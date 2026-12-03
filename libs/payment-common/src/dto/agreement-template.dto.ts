import { PaymentItemInputDto } from './payment-item-input.dto';

/**
 * Satış öncesi onaylanan yasal metin şablonları (ör. Ön Bilgilendirme Formu,
 * Mesafeli Satış Sözleşmesi). İçerik Markdown'dır ve `{{yerTutucu}}` alanları
 * satış anında doldurulur.
 *
 * Her kayıt bir sürümdür: taslaklar (DRAFT) düzenlenebilir; yayımlanan (PUBLISHED)
 * sürüm değiştirilemez ve aynı kapsamdaki önceki yayın ARCHIVED olur.
 */
export type AgreementTemplateStatus = 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';

export class AgreementTemplateDTO {
    id?: string;

    /** Metin türü — ör. PRE_INFORMATION, DISTANCE_SALES */
    key: string = '';

    /** Alıcıya gösterilen başlık — ör. "Ön Bilgilendirme Formu" */
    title: string = '';

    locale: string = 'tr-tr';

    /** Boşsa tüm ürün gruplarında geçerlidir */
    entityGroup?: string | null = null;

    /** Boşsa gruptaki tüm ürünlerde geçerlidir; doluysa entityGroup da dolu olmalıdır */
    entityName?: string | null = null;

    /** Boşsa tüm satıcılarda geçerlidir; doluysa yalnızca bu satıcı hesabının satışlarında */
    sellerAccountId?: string | null = null;

    /** Markdown içerik */
    content: string = '';

    status: AgreementTemplateStatus = 'DRAFT';

    /** Yayımlandığında atanır; aynı kapsamda artarak ilerler */
    version?: number | null = null;

    publishedAt?: Date | null = null;
    createdAt?: Date;
    updatedAt?: Date;
}

export class AgreementTemplateSearchDTO {
    page?: number;
    size?: number;
    key?: string;
    status?: AgreementTemplateStatus;
    locale?: string;
    entityGroup?: string;
    entityName?: string;
    sellerAccountId?: string;
}

/** Bir satışa uygulanacak yayımlanmış şablonu bulmak için kullanılan bağlam */
export class AgreementTemplateResolveDTO {
    key!: string;
    locale?: string;
    entityGroup?: string;
    entityName?: string;
    sellerAccountId?: string;
}

export interface AgreementTemplatePlaceholder {
    key: string;
    description: string;
}

/**
 * Şablonlarda kullanılabilecek yer tutucular. Satış anında Postral tarafından
 * doldurulur; listede olmayan bir yer tutucu içeren şablon yayımlanamaz.
 */
export const AGREEMENT_TEMPLATE_PLACEHOLDERS: readonly AgreementTemplatePlaceholder[] = [
    { key: 'saticiUnvan', description: 'Satıcı hesabının unvanı / adı' },
    { key: 'saticiAdres', description: 'Satıcı hesabının adresi' },
    { key: 'saticiVergiDairesi', description: 'Satıcı vergi dairesi' },
    { key: 'saticiVergiNo', description: 'Satıcı vergi / kimlik numarası' },
    { key: 'saticiEposta', description: 'Satıcı e-posta adresi' },
    { key: 'saticiTelefon', description: 'Satıcı telefon numarası' },
    { key: 'aliciAdi', description: 'Alıcı fatura hesabının adı' },
    { key: 'aliciAdres', description: 'Alıcı fatura adresi' },
    { key: 'aliciEposta', description: 'Alıcı e-posta adresi' },
    { key: 'aliciTelefon', description: 'Alıcı telefon numarası' },
    { key: 'urunAdi', description: 'Satılan ürünün adı' },
    { key: 'varyant', description: 'Ürün varyantı (ör. lisans süresi)' },
    { key: 'adet', description: 'Adet' },
    { key: 'toplamTutar', description: 'Vergiler dahil toplam tutar' },
    { key: 'vergiTutari', description: 'Toplam tutara dahil vergi' },
    { key: 'odemeYontemi', description: 'Seçilen ödeme kanalı' },
    { key: 'siparisTarihi', description: 'Siparişin oluşturulduğu tarih' },
];

const PLACEHOLDER_PATTERN = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;

/** İçerikte geçen yer tutucu anahtarlarını (tekrarsız) döndürür. */
export function findAgreementTemplatePlaceholders(content: string): string[] {
    const keys = new Set<string>();
    for (const match of (content ?? '').matchAll(PLACEHOLDER_PATTERN)) {
        keys.add(match[1]);
    }
    return [...keys];
}

/** İçerikte geçen ama {@link AGREEMENT_TEMPLATE_PLACEHOLDERS} listesinde olmayan anahtarlar. */
export function findUnknownAgreementTemplatePlaceholders(content: string): string[] {
    const known = new Set(AGREEMENT_TEMPLATE_PLACEHOLDERS.map((p) => p.key));
    return findAgreementTemplatePlaceholders(content).filter((key) => !known.has(key));
}

/** Metinlerin satışa özel doldurulmasında kullanılan, istemcinin seçimlerine bağlı bağlam */
export class AgreementContextDTO {
    locale?: string;
    /** Seçilen ödeme kanalı; `{{odemeYontemi}}` için kullanılır */
    paymentChannelId?: string;
    /** Varyasyon kodu → alıcıya gösterilecek ad (ör. `3months` → `3 aylık`) */
    variationLabels?: Record<string, string>;
}

export class AgreementRenderRequestDTO extends AgreementContextDTO {
    items!: PaymentItemInputDto[];
    customerAccountId!: string;
    currency!: string;
    saleMode?: string;
}

/** Satışa özel doldurulmuş metin. `contentHash`, ödeme başlatılırken onay kanıtı olarak geri gönderilir. */
export class RenderedAgreementDTO {
    templateId!: string;
    key!: string;
    title!: string;
    version!: number;
    locale!: string;
    sellerAccountId?: string | null;
    /** Doldurulmuş Markdown */
    content!: string;
    contentHash!: string;
}

export class AcceptedAgreementDTO {
    templateId!: string;
    contentHash!: string;
}

/** Ödemeye bağlı, onaylanmış metnin değişmez kopyası */
export class PaymentAgreementDTO {
    id!: string;
    paymentId!: string;
    templateId!: string;
    key!: string;
    title!: string;
    templateVersion!: number;
    locale!: string;
    sellerAccountId?: string | null;
    content!: string;
    contentHash!: string;
    acceptedAt!: Date;
}

/** Kullanıcı/hesap kaynaklı değerlerin Markdown veya HTML olarak yorumlanmasını engeller. */
export function escapeAgreementValue(value: string): string {
    return value
        .replace(/\r?\n/g, ' ')
        // `<>&"` dışındaki tüm ASCII noktalama işaretleri (autolink'i de engeller).
        // Entity'lerdeki `;` kaçmasın diye HTML kaçışından önce yapılır.
        .replace(/[!#$%'()*+,\-./:;=?@[\\\]^_`{|}~]/g, '\\$&')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/** `{{anahtar}}` yer tutucularını kaçışlı değerlerle doldurur; değeri olmayanlar `—` olur. */
export function fillAgreementTemplate(
    content: string,
    values: Record<string, string | null | undefined>,
): string {
    return (content ?? '').replace(PLACEHOLDER_PATTERN, (_, key: string) => {
        const value = values[key]?.trim();
        return value ? escapeAgreementValue(value) : '—';
    });
}
