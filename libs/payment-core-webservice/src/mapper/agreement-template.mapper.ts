import { Injectable } from '@nestjs/common';
import { AgreementTemplate } from '@tk-postral/postral-entities';
import { AgreementTemplateDTO } from '@tk-postral/payment-common';

@Injectable()
export class AgreementTemplateMapper {
    toDto(entity: AgreementTemplate): AgreementTemplateDTO {
        return {
            id: entity.id,
            key: entity.key,
            title: entity.title,
            locale: entity.locale,
            entityGroup: entity.entityGroup,
            entityName: entity.entityName,
            sellerAccountId: entity.sellerAccountId,
            content: entity.content,
            status: entity.status,
            version: entity.version,
            publishedAt: entity.publishedAt,
            submittedAt: entity.submittedAt,
            reviewNote: entity.reviewNote,
            createdAt: entity.createdAt,
            updatedAt: entity.updatedAt,
        };
    }
}
