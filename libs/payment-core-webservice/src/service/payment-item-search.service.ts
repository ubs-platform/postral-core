import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
    In,
    Repository,
} from 'typeorm';
import {
    PaymentItemDTO,
    PaymentItemSearchDTO,
} from '@tk-postral/payment-common';
import { PostralPaymentItem } from '@tk-postral/postral-entities';
import { PaymentItemMapper } from '../mapper/payment-item.mapper';
import { UserAuthBackendDTO } from '@ubs-platform/users-common';
import { isPostralAdmin } from './agreement-render.service';
import { AuthUtilService } from './auth-util.service';
import { itemDetailFilters } from '../util/item-detail-filters';

@Injectable()
export class PaymentItemSearchService {
    constructor(
        @InjectRepository(PostralPaymentItem)
        private readonly paymentrepo: Repository<PostralPaymentItem>,
        private paymentItemMapper: PaymentItemMapper,
        private authUtil: AuthUtilService,
    ) { }

    /** Sistem içi arama; kullanıcı istekleri için {@link findItemsForUser} kullanılır. */
    async findItemsByCriteria(criteria: PaymentItemSearchDTO): Promise<PaymentItemDTO[]> {
        return this.paymentItemMapper.toDto(await this.paymentrepo.find({ where: this.toWhere(criteria) }));
    }

    async findItemsForUser(criteria: PaymentItemSearchDTO, user: UserAuthBackendDTO): Promise<PaymentItemDTO[]> {
        const where = this.toWhere(criteria);
        const items = await this.paymentrepo.find({
            where: isPostralAdmin(user) ? where : await this.limitToUser(where, criteria, user),
        });
        return this.paymentItemMapper.toDto(items);
    }

    private toWhere(criteria: PaymentItemSearchDTO): any {
        const where: any = itemDetailFilters(criteria);
        if (criteria.id) {
            where.id = criteria.id;
        }
        if (criteria.variation) {
            where.variation = criteria.variation;
        }
        if (criteria.name) {
            where.name = criteria.name;
        }
        if (criteria.paymentId) {
            where.payment = { id: criteria.paymentId };
        }
        if (criteria.sellerAccountId) {
            where.sellerAccountId = criteria.sellerAccountId;
        }
        if (criteria.entityGroup) {
            where.entityGroup = criteria.entityGroup;
        }
        if (criteria.entityId) {
            where.entityId = criteria.entityId;
        }
        return where;
    }

    /** Kullanıcının müşteri olduğu ödemelerin kalemleri veya kendi sattığı kalemler. */
    private async limitToUser(where: any, criteria: PaymentItemSearchDTO, user: UserAuthBackendDTO): Promise<any[]> {
        const accountIds = await this.authUtil.fetchUserAccountIds(user.id);
        const sellerAccountIds = criteria.sellerAccountId
            ? accountIds.filter((id) => id === criteria.sellerAccountId)
            : accountIds;
        return [
            { ...where, payment: { ...where.payment, customerAccountId: In(accountIds) } },
            { ...where, sellerAccountId: In(sellerAccountIds) },
        ];
    }

}
