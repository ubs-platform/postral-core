import { Transaction } from 'typeorm';
import { Account } from './account.entity';
import { AppComission } from './app-commission.entity';
import { ItemPrice } from './item-price.entity';
import { Item } from './item.entity';
import { PostralPaymentItem } from './payment-item.entity';
import { PostralPaymentTax } from './payment-tax.entity';
import { Payment } from './payment.entity';
import { SellerPaymentOrder } from './seller-payment-order.entity';
import { Address } from './address.entity';
import { ItemTaxEntity, ItemTaxVariation } from './item-tax.entity';
import { PaymentChannelOperation } from './payment-channel-operation.entity';
import { Invoice } from './invoice.entity';
import { SnapshotAddress } from './snapshot-address.entity';
import { SnapshotAccount } from './snapshot-account.entity';
import { PostralPaymentEvent } from './payment-event.entity';
import { RefundRequest } from './refund-request.entity';
import { RefundRequestItem } from './refund-request-item.entity';
import { AccountPaymentTransaction } from './account-payment-transaction.entity';
import { ReportQuery } from './report-query.entity';
import { Report } from './report.entity';
import { ReportTaxGroup } from './report-tax-group.entity';
import { ReportPaymentRelation } from './report-payment-relation.entity';
import { ReportExpense } from './report-expense.entity';
import { AdminSettings } from './admin-settings.entity';
import { DummyEcommerceOperation } from './dummy-ecommerce-operation.entity';
import { WebhookConfig } from './webhook-config.entity';
import { WebhookEventLog } from './webhook-event-log.entity';
import { PaymentChannelConfig } from './payment-channel-config.entity';
import { ExternalPlatform } from './external-platform.entity';

import { BankAccount } from './bank-account.entity';
import { SnapshotBankAccount } from './snapshot-bank-account.entity';
import { ReportItem } from './report-item.entity';
import { ReportPlatform } from './report-platform.entity';
import { PlatformSetup } from './platform-setup.entity';
import { AgreementTemplate } from './agreement-template.entity';
import { PaymentAgreement } from './payment-agreement.entity';
import { AgreementPresentation } from './agreement-presentation.entity';

export { PaymentChannelConfig };

export const PaymentsEntities = [
    PlatformSetup,
    AgreementTemplate,
    PaymentAgreement,
    AgreementPresentation,
    PostralPaymentItem,
    Payment,
    PostralPaymentTax,
    AppComission,
    Account,
    BankAccount,
    Item,
    ItemPrice,
    ItemTaxEntity,
    SellerPaymentOrder,
    Address,
    ItemTaxVariation,
    PaymentChannelOperation,
    Invoice,
    SnapshotAddress,
    SnapshotAccount,
    SnapshotBankAccount,
    PostralPaymentEvent,
    RefundRequest,
    RefundRequestItem,
    AccountPaymentTransaction,
    ReportQuery,
    Report,
    ReportTaxGroup,
    ReportPaymentRelation,
    ReportExpense,
    AdminSettings,
    DummyEcommerceOperation,
    WebhookConfig,
    WebhookEventLog,
    PaymentChannelConfig,
    ExternalPlatform,
    SnapshotBankAccount,
    ReportItem,
    ReportPlatform,
    // AppComissionElderly,
    // InvoiceAddressLegacy,
    // InvoiceAccountLegacy
];

export {
    PlatformSetup,
    AgreementTemplate,
    PaymentAgreement,
    AgreementPresentation,
    PostralPaymentItem,
    Payment,
    PostralPaymentTax,
    AppComission,
    Account,
    BankAccount,
    Item,
    ItemPrice,
    SellerPaymentOrder,
    Address,
    ItemTaxEntity,
    ItemTaxVariation,
    PaymentChannelOperation,
    Invoice,
    SnapshotAddress as InvoiceAddress,
    SnapshotAccount as InvoiceAccount,
    SnapshotBankAccount as InvoiceBankAccount,
    PostralPaymentEvent,
    RefundRequest,
    RefundRequestItem,
    AccountPaymentTransaction,
    ReportQuery,
    Report,
    ReportTaxGroup,
    ReportPaymentRelation,
    ReportExpense as ReportComission,
    ReportExpense,
    AdminSettings,
    DummyEcommerceOperation,
    WebhookConfig,
    WebhookEventLog,
    ExternalPlatform,
    // AppComissionElderly,
    // InvoiceAddressLegacy,
    // InvoiceAccountLegacy,
    SnapshotBankAccount,
    ReportItem,
    ReportPlatform,

}

// export * from './payment-item.entity';
// export * from './payment.entity';
// export * from './account.entity';
// export * from './app-commission.entity';
// export * from './payment-tax.entity';
// export * from './payment.entity';
// export * from "./address.entity"
// export * from "./item.entity"
// export * from "./item-price.entity"
// export * from "./transaction.entity"
// export * from "./item-tax.entity"
// export * from "./payment-channel-operation.entity"
// export * from "./invoice.entity"
// export * from "./invoice-account.entity"
// export * from "./invoice-address.entity"
// export * from './payment-event.entity';
// export * from './refund-request.entity';
// export * from './refund-request-item.entity';
// export * from './account-payment-transaction.entity';
// export * from './report-query.entity';
// export * from './report.entity';
// export * from "./report-tax-group.entity"
// export * from "./report-comission.entity"
