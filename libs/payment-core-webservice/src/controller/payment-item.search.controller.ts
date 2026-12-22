import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import { CurrentUser, JwtAuthGuard } from "@ubs-platform/users-microservice-helper";
import { UserAuthBackendDTO } from "@ubs-platform/users-common";
import { PaymentItemSearchService } from "../service/payment-item-search.service";
import { PaymentItemSearchDTO } from "@tk-postral/payment-common";

@Controller('payment-items')
export class PaymentItemSearchController {
    /**
     *
     */
    constructor(private paymentItemSearchService: PaymentItemSearchService) {
        
        
    }   

    @Get()
    @UseGuards(JwtAuthGuard)
    async searchItems(
        @Query() query: PaymentItemSearchDTO,
        @CurrentUser() user: UserAuthBackendDTO,
    ) {
        return this.paymentItemSearchService.findItemsForUser(query, user);
    }
}