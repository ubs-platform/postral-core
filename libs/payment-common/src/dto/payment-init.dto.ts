
import { PaymentItemInputDto } from './payment-item-input.dto';

export const MAX_PAYMENT_NOTE_LENGTH = 10_000;

export class PaymentInitDTO {
    constructor(partial: Partial<PaymentInitDTO>) {
        Object.assign(this, partial);
    }

    // id: string;

    type!: 'PURCHASE' | 'REFUND';
    note?: string;

    // totalAmount: number;

    /**
     * Euro (€ or EUR), US Dollars($ or USD), Turkish Lira (₺ or TRY), etc...
     */
    currency!: string;

    saleMode!: string;

    items!: PaymentItemInputDto[];

    // refundPaymentId?: string; // Only for REFUND type

    customerAccountId!: string;

    // Faturalama adresi (opsiyonel). Verilmezse müşteri hesabının defaultAddress'i kullanılır.
    billingAddressId?: string;

    refundRequestId?: string; // Only for REFUND type

    activeSessionId?: string; // If a payment has been initiated and not yet completed, the ID of the session associated with this payment is stored here. This prevents a user from initiating multiple payments simultaneously.
    generateActiveSessionId?: boolean; // If true, a new active session ID will be generated for this payment. This is useful for ensuring that each payment initiation is unique and can be tracked separately.
    failOnPaymentChannelFailure?: boolean; // If true, the payment initiation will fail if the selected payment channel encounters an error. This is useful for ensuring that the user is aware of any issues with the payment channel before proceeding.

    /**
     * Alıcının onayladığı metin gösteriminin kimliği (`agreement-template/render` →
     * `presentation/:id/accept`). PURCHASE ödemelerinde satışa uyan yayımlanmış bir şablon
     * varsa zorunludur; gösterim başka kullanıcıya aitse, süresi dolduysa, kullanıldıysa
     * veya metin o andan beri değiştiyse ödeme başlatılmaz.
     */
    agreementPresentationId?: string;
}