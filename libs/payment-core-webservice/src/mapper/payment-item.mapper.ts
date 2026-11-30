import { Injectable } from '@nestjs/common';
import { PaymentItemDTO } from '@tk-postral/payment-common';
import { PostralPaymentItem } from '@tk-postral/postral-entities';
import { exec } from 'child_process';
import { InvoiceAddressMapper } from './invoice-address.mapper';
import { InvoiceAccountMapper } from './invoice-account.mapper';

@Injectable()
export class PaymentItemMapper {

    constructor(private invoiceAddressMapper: InvoiceAddressMapper, private invoiceAccountMapper: InvoiceAccountMapper) { }

    toEntity(dto: PaymentItemDTO): PostralPaymentItem {
        // if (dto.appComissionAmount == 0) {
        //     exec(`kdialog --msgbox "PaymentItemMapper toEntity appComissionAmount is 0 for itemId: ${dto.itemId}, name: ${dto.name}"`);
        //     debugger
        // }
        const pi = new PostralPaymentItem();
        pi.originalPaymentItemId = dto.originalPaymentItemId;
        pi.itemId = dto.itemId;
        pi.name = dto.name;
        pi.note = dto.note ?? undefined;
        pi.quantity = dto.quantity;
        pi.unitAmount = dto.unitAmount;
        pi.originalUnitAmount = dto.originalUnitAmount;
        pi.totalAmount = dto.totalAmount;
        pi.taxPercent = dto.taxPercent;
        pi.taxAmount = dto.taxAmount;
        pi.unTaxAmount = dto.unTaxAmount;
        pi.variation = dto.variation;
        pi.entityGroup = dto.entityGroup;
        pi.entityId = dto.entityId;
        pi.entityName = dto.entityName;
        pi.isPhysical = dto.isPhysical ?? false;
        pi.metaEntityGroup = dto.metaEntityGroup;
        pi.metaEntityName = dto.metaEntityName;
        pi.metaEntityId = dto.metaEntityId;
        pi.sellerAccountId = dto.sellerAccountId;
        // pi.sellerAccountName = dto.sellerAccountName;
        pi.sellerSnapshotAccountId = dto.sellerSnapshotAccountId;
        pi.sellerSnapshotAddressId = dto.sellerSnapshotAddressId;
        pi.itemClass = dto.itemClass || "";
        pi.unit = dto.unit;
        pi.appComissionAmount = dto.appComissionAmount || 0;
        pi.appComissionPercent = dto.appComissionPercent || 0;
        return pi;
    }

    toDto(items: PostralPaymentItem[]): PaymentItemDTO[] {
        const dtos: PaymentItemDTO[] = [];
        for (let index = 0; index < items.length; index++) {
            const a = items[index];
            dtos.push({
                id: a.id,
                originalPaymentItemId: a.originalPaymentItemId,
                itemId: a.itemId,
                name: a.name,
                note: a.note ?? undefined,
                quantity: a.quantity,
                totalAmount: a.totalAmount,
                taxAmount: a.taxAmount,
                taxPercent: a.taxPercent,
                variation: a.variation,
                sellerAccountId: a.sellerAccountId,
                sellerAccountName: a.sellerAccountName,
                entityGroup: a.entityGroup!,
                entityId: a.entityId!,
                entityName: a.entityName!,
                isPhysical: a.isPhysical,
                metaEntityGroup: a.metaEntityGroup,
                metaEntityName: a.metaEntityName,
                metaEntityId: a.metaEntityId,
                itemClass: a.itemClass || "",
                unTaxAmount: a.unTaxAmount,
                originalUnitAmount: a.originalUnitAmount,
                unitAmount: a.unitAmount,
                unit: a.unit,
                refundCount: a.refundCount,
                appComissionAmount: a.appComissionAmount,
                appComissionPercent: a.appComissionPercent,
                // Yeni kaydedilmiş entity'de FK property boş kalır; relation nesnesinden okunur
                sellerSnapshotAccountId: a.sellerSnapshotAccountId ?? a.sellerSnapshotAccount?.id,
                sellerSnapshotAddressId: a.sellerSnapshotAddressId ?? a.sellerSnapshotAddress?.id,
                sellerSnapshotAccount: a.sellerSnapshotAccount ? this.invoiceAccountMapper.toDto(a.sellerSnapshotAccount) : undefined,
                sellerSnapshotAddress: a.sellerSnapshotAddress ? this.invoiceAddressMapper.toDto(a.sellerSnapshotAddress) : undefined,
            });
        }
        return dtos;
    }
}
