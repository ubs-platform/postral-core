import { DynamicModule, Module } from '@nestjs/common';
import { ClientProviderOptions, ClientsModule } from '@nestjs/microservices';

import { PaymentService } from './service/payment.service';
import { PaymentController } from './controller/payment.controller';
import { PaymentSearchService } from './service/payment-search.service';
import { PaymentSearchController } from './controller/payment-search.controller';
import { PaymentMapper } from './mapper/payment.mapper';
import { PaymentItemMapper } from './mapper/payment-item.mapper';
import { EventSenderService } from './service/event-management.service';
import { AccountService } from './service/account.service';
import { AccountMapper } from './mapper/account.mapper';
import { SubMerchantSourceService } from './service/sub-merchant-source.service';
import { AppComissionService } from './service/app-commission.service';
import { AppComissionMapper } from './mapper/app-comission.mapper';
import { AppComissionController } from './controller/app-comission.controller';
import { ItemMapper } from './mapper/item.mapper';
import { ItemService } from './service/item.service';
import { PaymentTaxMapper } from './mapper/payment-tax.mapper';
import { ItemPriceMapper } from './mapper/item-price.mapper';
import { ItemPriceService } from './service/item-price.service';
import { BackendJwtUtilsModule } from '@ubs-platform/users-microservice-helper';
import { SellerPaymentOrderService } from './service/seller-payment-order.service';
import { DummyEcommercePaymentChannelController } from './controller/dummy-ecommerce-payment-channel.controller';
import { AccountNewController } from './controller/account-controller';
import { AddressController } from './controller/address-controller';
import { AddressService } from './service/address.service';
import { AddressMapper } from './mapper/address.mapper';
import { ItemCrudService } from './service/item-crud.service';
import { ItemController } from './controller/item-controller';
import { ItemTaxController } from './controller/item-tax.controller';
import { ItemTaxService } from './service/item-tax.service';
import { ItemTaxMapper } from './mapper/item-tax.mapper';
import { MicroserviceController } from './controller/microservice-controller';
import { CalculationController } from './controller/calculation.controller';
import { OrderCalculationService } from './service/order-calculation.service';
import { PaymentOperationManagementService } from './service/payment-operation-management.service';
import { TransactionSearchController } from './controller/transaction-search.controller';
import { SellerPaymentOrderSearchService } from './service/transaction-search.service';
import { TransactionMapper } from './mapper/transaction.mapper';
import { PaymentItemSearchController } from './controller/payment-item.search.controller';
import { PaymentItemSearchService } from './service/payment-item-search.service';
import { InvoiceController } from './controller/invoice.controller';
import { PaymentAccessService } from './service/payment-access.service';
import { ReportAccessService } from './service/report-access.service';
import { InvoiceService } from './service/invoice.service';
import { InvoiceMapper } from './mapper/invoice.mapper';
import { InvoiceAddressMapper } from './mapper/invoice-address.mapper';
import { InvoiceAccountMapper } from './mapper/invoice-account.mapper';
import { PaymentMicroserviceController } from './controller/payment-microservice.controller';
import { AuthUtilService } from './service/auth-util.service';
import { RefundService } from './service/refund.service';
import { RefundController } from './refund.controller';
import { AccountPaymentTransactionService } from './service/account-payment-transaction.service';
import { AccountPaymentTransactionMapper } from './mapper/account-payment-transaction.mapper';
import { ReportQueryCrudService } from './service/report-query.service';
import { ReportQueryMapper } from './mapper/report-query.mapper';
import { ReportService } from './service/report.service';
import { ReportDigestionService } from './service/report-digestion.service';
import { ReportQueryController } from './controller/report-query.controller';
import { PaymentCommonService } from './service/payment-common.service';
import { ReportController } from './controller/report.controller';
import { ReportMapper } from './mapper/report-mapper';
import { AdminSettingsController } from './controller/admin-settings.controller';
import { AdminSettingsService } from './service/admin-settings.service';
import { CryptionUtil } from './util/cryption-util';
import { AdminOperationsService } from './service/admin-operations.service';
import { AdminOperationsController } from './controller/admin-operations.controller';
import { BillingService } from './service/billing.service';
import { UblGeneratorService } from './service/ubl-generator.service';
import { WebhookConfigService } from './service/webhook-config.service';
import { WebhookDispatchService } from './service/webhook-dispatch.service';
import { WebhookConfigController } from './controller/webhook-config.controller';
import { PaymentChannelConfigService } from './service/payment-channel-config.service';
import { PaymentChannelConfigMapper } from './mapper/payment-channel-config.mapper';
import { PaymentChannelConfigController } from './controller/payment-channel-config.controller';
import { AgreementTemplateService } from './service/agreement-template.service';
import { AgreementTemplateMapper } from './mapper/agreement-template.mapper';
import { AgreementTemplateController } from './controller/agreement-template.controller';
import { SellerAgreementTemplateController } from './controller/seller-agreement-template.controller';
import { AgreementRenderService } from './service/agreement-render.service';
import { ExternalPlatformService } from './service/external-platform.service';
import { ExternalPlatformMapper } from './mapper/external-platform.mapper';
import { ExternalPlatformController } from './controller/external-platform.controller';
import { PaymentCleanupService } from './service/payment-cleanup.service';
import { ExternalPlatformPaymentService } from './service/external-platform-payment.service';
import { SellerReportSeriesService } from './service/seller-report-series.service';
import { SellerReportSetupService } from './service/seller-report-setup.service';
import { SellerReportSetupController } from './controller/seller-report-setup.controller';
import { PlatformSetupService } from './service/platform-setup.service';
import { PlatformSetupController } from './controller/platform-setup.controller';

import { PostralEntitiesModule } from '@tk-postral/postral-entities';
import { CacheManagerModule } from '@ubs-platform/cache-manager';
import { NonProductionGuard } from './guard/non-production.guard';

@Module({
    imports: [
        PostralEntitiesModule,
        BackendJwtUtilsModule,
        CacheManagerModule,
    ],
    exports: [CacheManagerModule],
    providers: [
        AccountService,
        AccountMapper,
        SubMerchantSourceService,
        AppComissionService,
        AppComissionMapper,
        PaymentService,
        PaymentSearchService,
        PaymentMapper,
        PaymentItemMapper,
        EventSenderService,
        ItemMapper,
        ItemService,
        ItemCrudService,
        PaymentTaxMapper,
        ItemPriceMapper,
        ItemPriceService,
        SellerPaymentOrderService,
        AddressService,
        AddressMapper,
        ItemTaxMapper,
        ItemTaxService,
        OrderCalculationService,
        PaymentOperationManagementService,
        SellerPaymentOrderSearchService,
        TransactionMapper,
        PaymentSearchService,
        PaymentItemSearchService,
        InvoiceService,
        PaymentAccessService,
        ReportAccessService,
        InvoiceMapper,
        InvoiceAddressMapper,
        InvoiceAccountMapper,
        AccountPaymentTransactionService,
        AccountPaymentTransactionMapper,
        AuthUtilService,
        RefundService,
        ReportQueryCrudService,
        ReportQueryMapper,
        ReportService,
        SellerReportSeriesService,
        SellerReportSetupService,
        PlatformSetupService,
        ReportDigestionService,
        PaymentCommonService,
        ReportMapper,
        AdminSettingsService,
        CryptionUtil,
        AdminOperationsService,
        BillingService,
        UblGeneratorService,
        WebhookConfigService,
        WebhookDispatchService,
        PaymentChannelConfigService,
        PaymentChannelConfigMapper,
        AgreementTemplateService,
        AgreementTemplateMapper,
        AgreementRenderService,
        ExternalPlatformService,
        ExternalPlatformMapper,
        ExternalPlatformPaymentService,
        PaymentCleanupService,
        // TODO: Debugging için kullanılan kdialog sınıflarını farklı bir modül ve uygulama yapmak daha iyi olabilir...
        NonProductionGuard
    ],
    controllers: [
        PaymentController,
        PaymentSearchController,
        AddressController,
        AppComissionController,
        MicroserviceController,
        ReportController,
        ItemController,
        AccountNewController,
        SellerReportSetupController,
        PlatformSetupController,
        DummyEcommercePaymentChannelController,
        ItemTaxController,
        CalculationController,
        TransactionSearchController,
        PaymentItemSearchController,
        InvoiceController,
        PaymentMicroserviceController,
        RefundController,
        ReportQueryController,
        AdminSettingsController,
        AdminOperationsController,
        WebhookConfigController,
        PaymentChannelConfigController,
        AgreementTemplateController,
        SellerAgreementTemplateController,
        ExternalPlatformController,
    ],
})
export class PaymentCoreWebserviceModule {
    static register(clientProvider: ClientProviderOptions): DynamicModule {
        return {
            module: PaymentCoreWebserviceModule,
            imports: [ClientsModule.register([clientProvider])],
        };
    }
}
