import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Capability, UserAuthBackendDTO } from '@ubs-platform/users-common';
import { isPostralAdmin } from './agreement-render.service';
import { AuthUtilService } from './auth-util.service';
import { PaymentCommonService } from './payment-common.service';

export interface PaymentAccess {
    /** Satıcı hesapları; tanımsızsa ödemenin bütün kalemleri görülebilir (müşteri veya yönetici). */
    onlySellerAccountIds?: Set<string>;
}

/** Tek bir ödemeyi kimin görebileceğine ve yürütebileceğine karar verir. */
@Injectable()
export class PaymentAccessService {
    constructor(
        private payments: PaymentCommonService,
        private authUtil: AuthUtilService,
    ) {}

    /** Müşteri, ödemede kalemi olan satıcı veya yönetici. Diğerleri için ödeme yok sayılır (404). */
    async assertCanView(paymentId: string, user: UserAuthBackendDTO): Promise<PaymentAccess> {
        const payment = await this.payments.findPaymentByIdRaw(paymentId);
        if (payment && isPostralAdmin(user)) {
            return {};
        }
        if (payment) {
            const accountIds = new Set(await this.authUtil.fetchUserAccountIds(user.id));
            if (payment.customerAccountId && accountIds.has(payment.customerAccountId)) {
                return {};
            }
            const full = await this.payments.findPaymentByIdRaw(paymentId, true);
            const own = (full?.items ?? [])
                .map((item) => item.sellerAccountId)
                .filter((id): id is string => !!id && accountIds.has(id));
            if (own.length) {
                return { onlySellerAccountIds: new Set(own) };
            }
        }
        throw new NotFoundException('Payment not found');
    }

    /** Ödemeyi yalnızca müşterisi (veya yönetici) başlatabilir ve iptal edebilir. */
    async assertCanPay(paymentId: string, user: UserAuthBackendDTO): Promise<void> {
        const { onlySellerAccountIds } = await this.assertCanView(paymentId, user);
        if (onlySellerAccountIds) {
            throw new ForbiddenException('Only the customer can start or cancel this payment');
        }
    }

    /**
     * Açık ödemeyi faturayı kesen hesabın düzenleyebilen üyeleri onaylar; yöneticiye istisna yoktur.
     * hasOwnership ADMIN rolünü otomatik geçirdiği için üyelik hesap listesinden kontrol edilir.
     */
    async assertCanConfirm(sellerAccountId: string, user: UserAuthBackendDTO): Promise<void> {
        const editable = await this.authUtil.fetchUserAccountIds(user.id, [[Capability.OWNER], [Capability.EDIT]]);
        if (!editable.includes(sellerAccountId)) {
            throw new ForbiddenException('Only the account issuing the invoice can confirm this payment');
        }
    }

    visibleItems<T extends { sellerAccountId?: string }>(items: T[], { onlySellerAccountIds }: PaymentAccess): T[] {
        return onlySellerAccountIds
            ? items.filter((item) => !!item.sellerAccountId && onlySellerAccountIds.has(item.sellerAccountId))
            : items;
    }
}
