import { ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Payment, SellerPaymentOrder } from '@tk-postral/postral-entities';
import {
    In,
    Repository,
    MoreThanOrEqual,
    LessThanOrEqual,
    Between,
} from 'typeorm';
import { PaymentMapper } from '../mapper/payment.mapper';
import {
    AccountDTO,
    PaymentDTO,
    PaymentSearchPaginationFlatDTO,
    PaymentTransactionSearchDTO,
    PaymentTransactionSearchPaginationDTO,
    SellerPaymentOrderDTO,
} from '@tk-postral/payment-common';
import { TypeormSearchUtil } from './base/typeorm-search-util';
import { EntityOwnershipService } from '@ubs-platform/users-microservice-helper';
import { Capability, UserAuthBackendDTO } from '@ubs-platform/users-common';
import { PostralConstants } from '../util/consts';
import { lastValueFrom } from 'rxjs';
import { AccountMapper } from '../mapper/account.mapper';
import { AccountService } from './account.service';
import { PaymentSearchFlatDTO } from '@tk-postral/payment-common';
import { TransactionMapper } from '../mapper/transaction.mapper';
import { PaymentTransactionDTO } from '@tk-postral/payment-common';
import { exec } from 'child_process';
import { AuthUtilService } from './auth-util.service';

@Injectable()
export class SellerPaymentOrderSearchService {

    constructor(
        @InjectRepository(SellerPaymentOrder)
        private readonly transactionRepo: Repository<SellerPaymentOrder>,
        private transactionMapper: TransactionMapper,

        private eoService: EntityOwnershipService,
        private accountMapper: AccountMapper,
        private accountService: AccountService,
        private authUtilService: AuthUtilService,
        @InjectRepository(Payment)
        private readonly paymentRepo: Repository<Payment>,
    ) { }

    /** Siparişi yalnızca satıcı hesabını görebilen kullanıcıya veya ADMIN'e döner. */
    async fetchById(id: string, user: UserAuthBackendDTO) {
        const transaction = await this.transactionRepo.findOneBy({ id });
        // Yetkisiz erişim de 404 döner; siparişin varlığı belli edilmez.
        if (
            !transaction ||
            (!user.roles?.includes('ADMIN') &&
                !(await this.fetchAccountIds(user)).includes(transaction.targetAccountId))
        ) {
            throw new NotFoundException('Transaction not found');
        }
        return (await this.withExternalPlatform([this.transactionMapper.toDto(transaction)]))[0];
    }

    async findByPaymentIdAndAccountId(paymentId: string, accountId: string): Promise<SellerPaymentOrderDTO> {
        const transaction = await this.transactionRepo.findOne({
            where: {
                paymentId,
                targetAccountId: accountId,
            },
        });
        if (!transaction) {
            throw new Error('Transaction not found');
        }
        return (await this.withExternalPlatform([this.transactionMapper.toDto(transaction)]))[0];
     }

    async findAll(
        modelSearch: PaymentTransactionSearchDTO,
        user?: UserAuthBackendDTO,
    ): Promise<PaymentTransactionDTO[]> {
        const where = await this.searchWhereQuery(modelSearch, user);
        return this.withExternalPlatform((await this.transactionRepo.find({ where })).map((p) =>
            this.transactionMapper.toDto(p),
        ));
    }

    async modelSearch(
        modelSearch: PaymentTransactionSearchPaginationDTO,
        user?: UserAuthBackendDTO,
    ) {
        const where = await this.searchWhereQuery(modelSearch, user);
        const sortKey = modelSearch.sortBy || 'createdAt';
        const sortOrder = modelSearch.sortRotation || 'desc';
        const result = (
            await TypeormSearchUtil.modelSearch<SellerPaymentOrder>(
                this.transactionRepo,
                modelSearch.size,
                modelSearch.page,
                { [sortKey]: sortOrder },
                [],
                where,
            )
        ).map((p) => this.transactionMapper.toDto(p));
        await this.withExternalPlatform(result.content);
        return result;
    }

    private async withExternalPlatform(orders: SellerPaymentOrderDTO[]): Promise<SellerPaymentOrderDTO[]> {
        if (!orders.length) {
            return orders;
        }
        const payments = await this.paymentRepo.find({
            where: { id: In([...new Set(orders.map(order => order.paymentId))]) },
            select: ['id', 'externalPlatformId'],
            loadEagerRelations: false,
        });
        const platformByPayment = new Map(payments.map(payment => [payment.id, payment.externalPlatformId]));
        for (const order of orders) {
            order.externalPlatformId = platformByPayment.get(order.paymentId);
        }
        return orders;
    }


    private async searchWhereQuery(
        modelSearch: PaymentTransactionSearchDTO,
        user?: UserAuthBackendDTO,
    ) {
        const where = {};
        let orClause = [{}];
        const requestedAccountIds = modelSearch.targetAccountIds?.split(',');

        if (!user) {
            throw new UnauthorizedException();
        }
        if (modelSearch.admin === 'true') {
            if (!user.roles?.includes('ADMIN')) {
                throw new ForbiddenException('Only admins can search with admin=true');
            }
            if (requestedAccountIds) {
                Object.assign(where, { targetAccountId: In(requestedAccountIds) });
            }
        } else {
            // İstenen hesaplardan yalnızca kullanıcının yetkili oldukları aranır.
            const authorizedAccountIds = await this.fetchAccountIds(user);
            Object.assign(where, {
                targetAccountId: In(
                    requestedAccountIds
                        ? authorizedAccountIds.filter((id) => requestedAccountIds.includes(id))
                        : authorizedAccountIds,
                ),
            });
        }

        if (modelSearch.id) {
            Object.assign(where, { id: modelSearch.id });
        }


        if (modelSearch.sourceAccountIds) {
            Object.assign(where, {
                sourceAccountId: In(modelSearch.sourceAccountIds.split(',')),
            });
        }


        if (modelSearch.paymentStatus) {
            Object.assign(where, {
                paymentStatus: In(modelSearch.paymentStatus.split(',')),
            });
        }

        if (modelSearch.paymentId) {
            Object.assign(where, {
                paymentId: modelSearch.paymentId,
            });
        }

        if (modelSearch.dateFrom && modelSearch.dateTo) {
            Object.assign(where, {
                createdAt: Between(modelSearch.dateFrom, modelSearch.dateTo),
            });
        } else if (modelSearch.dateFrom) {
            Object.assign(where, {
                createdAt: MoreThanOrEqual(modelSearch.dateFrom),
            });
        } else if (modelSearch.dateTo) {
            Object.assign(where, {
                createdAt: LessThanOrEqual(modelSearch.dateTo),
            });
        }
        // exec(`kdialog --msgbox "Search where clause: ${JSON.stringify(where)}  admin ${modelSearch.admin}  clauses ${JSON.stringify(orClause)}  user ${user ? user.id : 'null'}"`);
        return orClause.map((clause) => ({ ...where, ...clause }));
    }

    private async fetchAccountIds(user: UserAuthBackendDTO) {
        const authorizedAccountIds = await lastValueFrom(
            this.eoService.searchOwnershipEntityIdsByUser({
                entityGroup: PostralConstants.ENTITY_GROUP_POSTRAL,
                entityName: PostralConstants.ENTITY_NAME_ACCOUNT,
                // capabilityAtLeastOne: ['OWNER', 'EDITOR', 'VIEWER'],
                requestedCapabilities: [[Capability.OWNER], [Capability.EDIT], [Capability.VIEW]],
                userId: user.id,
            })
        );
        return authorizedAccountIds;
    }

    public async fetchByIdWithRelationsInternal(id: string) {
        const transaction = await this.transactionRepo.findOne({
            where: { id },
            relations: ['sourceAccount', 'targetAccount', "sourceAccount.defaultAddress", "targetAccount.defaultAddress", "billingAddress"],
        });
        if (!transaction) {
            throw new Error('Transaction not found');
        }
        return transaction;
    }
}
