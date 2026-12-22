import { Controller, Get, Param, Query } from '@nestjs/common';
import { PaymentSearchService } from '../service/payment-search.service';
import { PaymentSearchPaginationFlatDTO, PaymentTransactionSearchPaginationDTO } from '@tk-postral/payment-common';
import { UserAuthBackendDTO } from '@ubs-platform/users-common';
import { ApiKeyAccess, CurrentUser } from '@ubs-platform/users-microservice-helper';
import { PaymentSearchFlatDTO } from '@tk-postral/payment-common';
import { SellerPaymentOrderSearchService } from '../service/transaction-search.service';

@Controller('seller-payment-order')
export class TransactionSearchController {
    constructor(private tss: SellerPaymentOrderSearchService) { }
    @Get()
    @ApiKeyAccess('postral.seller-order:read')
    public async fetchAll(
        @Query() search: PaymentTransactionSearchPaginationDTO,
        @CurrentUser() user: UserAuthBackendDTO,
    ) {
        return await this.tss.findAll(search, user);
    }

    @Get('/_search')
    @ApiKeyAccess('postral.seller-order:read')
    public async searchAll(
        @Query() search: PaymentTransactionSearchPaginationDTO,
        @CurrentUser() user: UserAuthBackendDTO,
    ) {
        return await this.tss.modelSearch(search, user);
    }

    @Get('/:id')
    @ApiKeyAccess('postral.seller-order:read')
    public async fetchById(
        @Param('id') id: string,
        @CurrentUser() user: UserAuthBackendDTO,
    ) {
        if (!id) {
            throw new Error('ID is required');
        }
        return await this.tss.fetchById(id, user);
    }

}