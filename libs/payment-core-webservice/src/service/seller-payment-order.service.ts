import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';

import { EntityManager, Repository } from 'typeorm';

import {
    SellerPaymentOrderDTO,
} from '@tk-postral/payment-common';

import { ArrayToObjectUtil, TaxCalculationUtil } from '@tk-postral/common-utils';
import { SellerPaymentOrder } from '@tk-postral/postral-entities';
import { exec } from 'child_process';
import { TransactionalService } from './base/transactional-service';

type SnapshotIds = Pick<
    SellerPaymentOrderDTO,
    'sellerSnapshotAccountId' | 'sellerSnapshotAddressId' | 'customerSnapshotAccountId' | 'customerSnapshotAddressId'
>;

const SNAPSHOT_ID_FIELDS: (keyof SnapshotIds)[] = [
    'sellerSnapshotAccountId',
    'sellerSnapshotAddressId',
    'customerSnapshotAccountId',
    'customerSnapshotAddressId',
];

/** keepExisting: kaynakta boş olan alanlar hedefteki değeri ezmez */
function copySnapshotIds(source: SnapshotIds, target: SnapshotIds, keepExisting = false) {
    for (const field of SNAPSHOT_ID_FIELDS) {
        target[field] = keepExisting ? (source[field] ?? target[field]) : source[field];
    }
}

@Injectable()
export class SellerPaymentOrderService extends TransactionalService {
    constructor(
        @InjectRepository(SellerPaymentOrder)
        private transactionRepository: Repository<SellerPaymentOrder>,
    ) {
        super();
    }

    toDto(entity: SellerPaymentOrder): SellerPaymentOrderDTO {
        const dto = new SellerPaymentOrderDTO();
        dto.id = entity.id;
        dto.amount = entity.amount;
        dto.currency = entity.currency;
        dto.paymentId = entity.paymentId;
        dto.targetAccountId = entity.targetAccountId;
        dto.sourceAccountId = entity.sourceAccountId;
        dto.paymentStatus = entity.paymentStatus;
        dto.untaxedAmount = entity.untaxedAmount;
        dto.taxAmount = entity.taxAmount;
        copySnapshotIds(entity, dto);
        return dto;
    }

    fromDto(dto: SellerPaymentOrderDTO): SellerPaymentOrder {
        const entity = new SellerPaymentOrder();
        if (dto.id) {
            entity.id = dto.id;
        }
        entity.untaxedAmount = TaxCalculationUtil.calculateUntaxedPrice(
            dto.amount,
            dto.taxAmount,
        );
        entity.taxAmount = dto.taxAmount;
        entity.amount = dto.amount;
        entity.currency = dto.currency;
        entity.paymentId = dto.paymentId;
        entity.targetAccountId = dto.targetAccountId;
        entity.sourceAccountId = dto.sourceAccountId;
        entity.billingAddressId = dto.billingAddressId;
        entity.paymentStatus = dto.paymentStatus;
        entity.errorStatus = dto.errorStatus;
        entity.sellerOrderType = dto.transactionType;
        entity.operationNote = dto.operationNote;
        entity.openPayment = dto.openPayment ?? false;
        copySnapshotIds(dto, entity);
        return entity;
    }

    async addTransaction(
        tr: SellerPaymentOrderDTO,
        manager?: EntityManager,
    ): Promise<SellerPaymentOrderDTO> {
        const repository = manager?.getRepository(SellerPaymentOrder) ?? this.transactionRepository;
        // zaten varsa varolanın durumunu vs. güncelle, yoksa yenisini ekle. Miktar değişmeyecek.
        const existing = await repository.findOne({
            where: {
                sourceAccountId: tr.sourceAccountId,
                targetAccountId: tr.targetAccountId,
                sellerOrderType: tr.transactionType,
                paymentId: tr.paymentId,
                currency: tr.currency,
            },
        });
        // debugger
        if (existing) {
            existing.paymentStatus = tr.paymentStatus;
            existing.updatedAt = new Date();
            existing.errorStatus = tr.errorStatus;
            existing.operationNote = tr.operationNote;
            // Gelen kayıtta snapshot yoksa mevcut bağlantı silinmez
            copySnapshotIds(tr, existing, true);
            // exec(`kdialog --msgbox "sellerSnapshotAccountId: ${existing.sellerSnapshotAccountId} customerSnapshotAccountId: ${existing.customerSnapshotAccountId} sellerSnapshotAddressId: ${existing.sellerSnapshotAddressId} customerSnapshotAddressId: ${existing.customerSnapshotAddressId} "   `);

            await repository.save(existing);
            return this.toDto(existing);
        }

        const entity = this.fromDto(tr);
        await repository.save(entity);
        // Save to DB logic here (omitted for brevity)
        return await this.toDto(entity);
    }

    async addSellerPaymentOrders(
        transactions: SellerPaymentOrderDTO[],
        manager?: EntityManager,
    ): Promise<SellerPaymentOrderDTO[]> {
        const transactionGrouped = ArrayToObjectUtil.arrayConditionCirculation(
            transactions,
            (a: SellerPaymentOrderDTO) => {
                return (
                    a.sourceAccountId +
                    '|' +
                    a.targetAccountId +
                    '|' +
                    a.transactionType +
                    '|' +
                    a.paymentId +
                    '|' +
                    a.currency +
                    '|' +
                    a.paymentStatus
                );
            },
            (object, key, mappingObject) => {
                const mappedObject = mappingObject[key];
                if (mappedObject == null) {
                    mappingObject[key] = {
                        amount: 0,
                        taxAmount: 0,
                        currency: object.currency,
                        paymentId: object.paymentId,
                        sourceAccountId: object.sourceAccountId,
                        targetAccountId: object.targetAccountId,
                        billingAddressId: object.billingAddressId,
                        paymentStatus: object.paymentStatus,
                        errorStatus: object.errorStatus,
                        operationNote: object.operationNote,
                        transactionType: object.transactionType,
                    } as SellerPaymentOrderDTO;
                    copySnapshotIds(object, mappingObject[key]);
                }
                const ptdto = mappingObject[key] as SellerPaymentOrderDTO;
                ptdto.amount += object.amount;
                ptdto.taxAmount += object.taxAmount;
            },
        );

        const values = Object.values(transactionGrouped).flat().flat();
        const savedTransactions: SellerPaymentOrderDTO[] = [];
        for (const tr of values) {
            const savedSellerPaymentOrder = await this.addTransaction(tr as SellerPaymentOrderDTO, manager);
            savedTransactions.push(savedSellerPaymentOrder);
        }
        return savedTransactions;
    }

    async updateInvoiceStatus(
        id: string,
        invoiceCount: number,
        hasFinalizedInvoice: boolean,
    ): Promise<void> {
        await this.transactionRepository.update(id, {
            invoiceCount,
            hasFinalizedInvoice,
        });
    }

    async closeOpenPaymentOrders(paymentId: string): Promise<void> {
        await this.transactionRepository.update({ paymentId }, { openPayment: false });
    }
}
