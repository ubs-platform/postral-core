import { UserAuthBackendDTO } from '@ubs-platform/users-common';
import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Payment, PostralPaymentItem, RefundRequest } from '@tk-postral/postral-entities';
import { EntityManager, Repository } from 'typeorm';
import { PaymentMapper } from '../mapper/payment.mapper';
import { PaymentItemMapper } from '../mapper/payment-item.mapper';
import { AmountCalculationUtil, TaxCalculationUtil } from '@tk-postral/common-utils';
import { EventSenderService } from './event-management.service';
import {
    PaymentItemDTO,
    PaymentInitDTO,
    MAX_PAYMENT_NOTE_LENGTH,
    PaymentDTO,
    TaxDTO,
    PaymentFullDTO,
    SellerPaymentOrderDTO,
    AccountDTO,
    AccountAddressDto,
    ItemListCalculationDto,
    RefundChannelPlan,
} from '@tk-postral/payment-common';
import { PaymentTaxMapper } from '../mapper/payment-tax.mapper';
import { TransactionMapper } from '../mapper/transaction.mapper';
import { PaymentCaptureInfoDTO } from '@tk-postral/payment-common/dto/capture-info.dto';
import { SellerPaymentOrderService } from './seller-payment-order.service';
import { AccountService } from './account.service';
import { OrderCalculationService } from './order-calculation.service';
import { PaymentOperationManagementService } from './payment-operation-management.service';
import { Subject } from 'rxjs';
import { Optional } from '@ubs-platform/crud-base-common/utils';
import { RefundRequestDTO } from '@tk-postral/payment-common';
import { Cron } from '@nestjs/schedule';
import { AccountPaymentTransactionService } from './account-payment-transaction.service';
import { ReportDigestionService } from './report-digestion.service';
import { PaymentCommonService } from './payment-common.service';
import { WebhookDispatchService } from './webhook-dispatch.service';
import { AddressService } from './address.service';
import { v4 as uuidv4 } from 'uuid';
import { exec } from 'child_process';
import { InvoiceAccountMapper } from '../mapper/invoice-account.mapper';
import { InvoiceAddressMapper } from '../mapper/invoice-address.mapper';
import { TransactionalService } from './base/transactional-service';
import { AgreementRenderService } from './agreement-render.service';

@Injectable()
export class PaymentService extends TransactionalService {
    paymentStream = new Subject<PaymentDTO>();

    // Default olarak 15 dakikadır uzun süredir bekleyen ödemeler FAILED olarak işaretlenir. BU süre env ile değiştirilebilir. (ms cinsinden)
    private readonly PAYMENT_EXPIRE_MS = parseInt(process.env["PAYMENT_EXPIRE_MS"] || "") || 15 * 60 * 1000;
    updatePaymentByOperationStatusesMap = new Map<string, Promise<PaymentDTO>>();
    onPaymentCompletedInflightMap: Map<string, Promise<void>> = new Map();

    constructor(
        @InjectRepository(Payment)
        private readonly paymentrepo: Repository<Payment>,
        private paymentMapper: PaymentMapper,
        private paymentItemMapper: PaymentItemMapper,
        private paymentTaxMapper: PaymentTaxMapper,
        private eventSenderService: EventSenderService,
        private sellerPaymentOrderService: SellerPaymentOrderService,
        private accountService: AccountService,
        private calcService: OrderCalculationService,
        private paymentOperationManagementService: PaymentOperationManagementService,
        private accountPaymentTransactionService: AccountPaymentTransactionService,
        private reportDigestionService: ReportDigestionService,
        private transactionMapper: TransactionMapper,
        private paymentCommonService: PaymentCommonService,
        private webhookDispatchService: WebhookDispatchService,
        private addressService: AddressService,
        private invoiceAccountMapper: InvoiceAccountMapper,
        private invoiceAddressMapper: InvoiceAddressMapper,
        private agreementRender: AgreementRenderService,
    ) {
        super();
    }

    async onModuleInit() {

        // this.localEventService.operationsUpdated.subscribe(async (paymentId) => {
        //     await this.updatePaymentByOperationStatuses(paymentId);
        // });
    }

    async findAllRaw(): Promise<Payment[]> {
        return this.paymentrepo.find();
    }

    async findItems(id: string): Promise<PaymentItemDTO[]> {
        const ac = await this.paymentrepo.find({
            relations: { items: true },
            where: { id: id },
        });
        return this.paymentItemMapper.toDto(ac[0].items);
    }

    async findTaxes(id: string): Promise<TaxDTO[]> {
        const ac = await this.paymentrepo.find({
            relations: { taxes: true },
            where: { id: id },
        });
        return this.paymentTaxMapper.toDto(ac[0].taxes);
    }

    @Cron('*/15 * * * * *') // Her 15 saniyede bir çalışır
    async checkAndUpdateWaitingPayments() {
        // Open payment olmayan ve WAITING durumunda olan ödemeleri bul ve updatePaymentByOperationStatuses ile güncelle.
        // Open paymentlar postral yerine satıcı/platform tarafından onaylanacağı için burada kontrol edilmeyecektir. Bu faturaların kontrollerini bu iki taraf yapması gerekir...
        // Daha önce neden sadece initiated durumundaki ödemeleri kontrol ediyorduk unuttum :/

        const waitingPayments = await this.paymentrepo.find({
            where: [{ paymentStatus: "INITIATED", openPayment: false },
            { paymentStatus: "WAITING", openPayment: false }
            ],
        });
        if (waitingPayments.length === 0) {
            return;
        }
        for (const payment of waitingPayments) {
            // TODO: Refund paymentlerin neden dummy controller'da true ayarlanmasına rağmen Failed geliyor bir bakmam lazım...
            await this.updatePaymentByOperationStatuses(payment.id, true);
        }

    }

    async findPaymentById(id: string, full: true): Promise<PaymentFullDTO>;
    async findPaymentById(id: string, full?: false): Promise<PaymentDTO>;
    async findPaymentById(
        id: string,
        full: boolean = false): Promise<PaymentDTO | PaymentFullDTO> {
        // Sen zaten booleansın 😭😭😭
        return await this.paymentCommonService.findPaymentById(id, full as any);
    }

    private async findPaymentByIdRaw(
        id: string,
        full = false,
    ): Promise<Optional<Payment>> {
        return await this.paymentCommonService.findPaymentByIdRaw(id, full);
    }

    async createRefundPayment(refundRequest: RefundRequestDTO) {
        if (refundRequest.status === 'APPROVED') {
            throw new Error('Refund request is already approved. Cannot create refund payment again.');
        }
        const originalPayment = await this.findPaymentByIdRaw(refundRequest.paymentId, true);
        if (!originalPayment) {
            throw new NotFoundException('Original payment not found for refund generation');
        }
        if (originalPayment.externalPlatformId) {
            throw new BadRequestException('External platform refunds are not supported yet; process the refund on the external platform');
        }
        if (originalPayment.type !== 'PURCHASE' || originalPayment.paymentStatus !== 'COMPLETED') {
            throw new BadRequestException('Can only refund completed PURCHASE payments');
        }
        let prepared: Payment | undefined;
        let channelRefundPlan: RefundChannelPlan[] | undefined;
        if (!await this.paymentrepo.exists({ where: { refundRequestId: refundRequest.id } })) {
            channelRefundPlan = await this.paymentOperationManagementService.prepareRefundChannelPlan(
                refundRequest, this.paymentMapper.toFullDto(originalPayment),
            );
            const items = refundRequest.items.map(item => {
                const original = originalPayment.items.find(candidate => candidate.id === item.paymentItemId);
                if (!original || item.refundAmount == null || item.refundTaxAmount == null || item.refundAmountWithoutTax == null) {
                    throw new BadRequestException('Refund item is missing original payment or amount information');
                }
                const dto = this.paymentItemMapper.toDto([original])[0];
                dto.originalPaymentItemId = original.id;
                dto.quantity = item.refundCount;
                dto.totalAmount = item.refundAmount;
                dto.taxAmount = item.refundTaxAmount;
                dto.unTaxAmount = item.refundAmountWithoutTax;
                dto.appComissionAmount = item.appComissionAmount ?? AmountCalculationUtil.multiplyNumberValues(
                    original.appComissionAmount, AmountCalculationUtil.divideNumberValues(item.refundCount, original.quantity));
                dto.sellerSnapshotAccountId = undefined;
                dto.sellerSnapshotAddressId = undefined;
                return dto;
            });
            const taxes = items.map(item => new TaxDTO(
                String(item.taxPercent), item.totalAmount, item.taxPercent, item.taxAmount, item.unTaxAmount));
            const calculation = new ItemListCalculationDto(
                items,
                AmountCalculationUtil.addNumberValues(...items.map(item => item.totalAmount)),
                AmountCalculationUtil.addNumberValues(...items.map(item => item.taxAmount)),
                taxes,
            );
            prepared = await this.generateEntityFromInitDto(new PaymentInitDTO({
                type: 'REFUND',
                currency: originalPayment.currency,
                customerAccountId: originalPayment.customerAccountId,
                refundRequestId: refundRequest.id,
                items,
            }), calculation);
            prepared.paymentStatus = 'WAITING';
        }
        const { payment: paymentSaved, plan } = await this.paymentrepo.manager.transaction(async manager => {
            const request = await manager.findOne(RefundRequest, {
                where: { id: refundRequest.id },
                lock: { mode: 'pessimistic_write' },
            });
            if (!request || request.status !== 'PENDING') {
                throw new BadRequestException('Refund request must be persisted and PENDING');
            }
            const existing = await manager.findOne(Payment, { where: { refundRequestId: refundRequest.id } });
            if (existing) {
                if (existing.paymentStatus === 'FAILED') {
                    throw new BadRequestException('Refund payment failed; reconcile its channel operations before retrying');
                }
                return { payment: existing, plan: request.channelRefundPlan };
            }
            if (!prepared) {
                throw new BadRequestException('Refund payment changed during preparation; retry the same request');
            }
            if (channelRefundPlan) {
                await manager.update(RefundRequest, request.id, { channelRefundPlan });
            }
            const saved = await manager.save(Payment, prepared);
            const full = await manager.findOneOrFail(Payment, {
                where: { id: saved.id }, relations: ['items', 'taxes'],
            });
            await this.generateSellerPaymentOrders(full, manager);
            await this.accountPaymentTransactionService.fromPayment(this.paymentMapper.toFullDto(full), manager);
            return { payment: saved, plan: channelRefundPlan };
        });

        await this.paymentOperationManagementService.startRefundPaymentOperationsForRefundRequest(
            refundRequest,
            await this.findPaymentById(paymentSaved.id, true) as PaymentFullDTO,
            await this.findPaymentById(refundRequest.paymentId, true) as PaymentFullDTO,
            plan ?? undefined,
        );

        const paymentDtoFinal = this.paymentMapper.toDto(paymentSaved);
        return paymentDtoFinal;
        // return await this.init(paymentInit);
    }

    private async postPaymentOperation(paymentSaved: Payment) {
        await this.generateSellerPaymentOrders(paymentSaved);
        // TODO: Belki itemler içinde boş olabilir diye şimdilik idden full çekip öyle gönderiyorum... İleride optimize edilebilir.
        await this.generateAccountPaymentTransactions(paymentSaved.id);
    }


    async generateAccountPaymentTransactions(paymentId: string) {
        const payment = await this.findPaymentById(paymentId, true) as PaymentFullDTO;
        await this.accountPaymentTransactionService.fromPayment(payment);
    }


    async generateSellerPaymentOrders(paymentReal: Payment, manager?: EntityManager) {

        let items: PaymentItemDTO[] = [];
        if (paymentReal.items?.length > 0) {
            items = this.paymentItemMapper.toDto(paymentReal.items);
        } else {
            items = await this.findItems(paymentReal.id);
        }
        const transactions: SellerPaymentOrderDTO[] = [];
        for (let index = 0; index < items.length; index++) {
            const paymentItem = items[index];
            const transaction = this.transactionMapper.fromPaymentItem(paymentItem, paymentReal);
            transactions.push(transaction);
        }

        return await this.sellerPaymentOrderService.addSellerPaymentOrders(transactions, manager);
    }

    async init(pdto: PaymentInitDTO, user?: UserAuthBackendDTO | null): Promise<PaymentDTO> {
        // Satışa uyan yayımlanmış metinler bu kullanıcıya gösterilip onaylanmadıysa veya
        // o andan beri değiştiyse ödeme oluşturulmaz.
        const acceptedAgreements = await this.agreementRender.prepareAcceptedAgreements(pdto, user);
        const p = await this.generateEntityFromInitDto(pdto);
        const presentationId = acceptedAgreements[0]?.presentationId;
        const paymentSaved = acceptedAgreements.length
            ? await this.paymentrepo.manager.transaction(async (manager) => {
                const saved = await manager.save(p);
                if (presentationId) {
                    await this.agreementRender.consumePresentation(manager, presentationId, saved.id);
                }
                await manager.save(acceptedAgreements.map((agreement) =>
                    Object.assign(agreement, { paymentId: saved.id })));
                return saved;
            })
            : await this.paymentrepo.save(p);
        const paymentDtoFinal = this.paymentMapper.toDto(paymentSaved);
        try {
            await this.eventSenderService.onPaymentInitialized(paymentDtoFinal);
        } catch (error: any) {
            console.error(error);
        }
        return paymentDtoFinal;
    }

    private async generateActiveSessionId(): Promise<string> {
        // Generate a random uuid
        let uuid = "";
        do {
            const candidateUUID = uuidv4();
            const existing = await this.paymentrepo.findOne({
                where: [
                    { activeSessionId: candidateUUID, paymentStatus: "INITIATED" },
                    { activeSessionId: candidateUUID, paymentStatus: "WAITING" }
                ]
            });
            if (!existing) {
                uuid = candidateUUID;
            }
        } while (!uuid);

        return uuid;
    }

    private async generateEntityFromInitDto(pdto: PaymentInitDTO, refundCalculation?: ItemListCalculationDto) {
        this.validatePaymentNotes(pdto);
        let activeSessionId: string | undefined = pdto.activeSessionId,
            generateActiveSessionId: boolean = pdto.generateActiveSessionId || false;

        if (generateActiveSessionId) {
            activeSessionId = await this.generateActiveSessionId();
        } else if (activeSessionId) {
            // Check if the activeSessionId is already in use for another payment that is not completed or failed
            const existing = await this.paymentrepo.findOne({
                where: [
                    { activeSessionId: pdto.activeSessionId, paymentStatus: "INITIATED" },
                    { activeSessionId: pdto.activeSessionId, paymentStatus: "WAITING" }
                ]
            });
            if (existing) {
                throw new BadRequestException('Active session ID is already in use for another payment');
            }
        }
        /**
         * else {
         *  // Bağımsız bir payment başlatılıyor. Bu durumda activeSessionId null olabilir ve bu payment ile ilişkilendirilmiş bir oturum yoktur.
         * }
         */

        const customerAccountId = pdto.customerAccountId; // TOOD: Auth'd user id gelmeli...
        const customerAccount = await this.accountService.fetchOne(customerAccountId);

        if (!customerAccount) {
            throw new NotFoundException(
                'Customer account not found for payment init'
            );
        }
        if (pdto.type === "REFUND" && !pdto.refundRequestId) {
            throw new BadRequestException('Refund request ID is required for REFUND type');
        }
        if (pdto.saleMode === undefined || pdto.saleMode.trim() === '') {
            pdto.saleMode = 'DEFAULT';
        }

        let taxesFromItems: TaxDTO[] = [], items: PostralPaymentItem[] = [];
        // transactions: {[sourceAccountId: string]: PaymentTransactionDTO} = {};
        let totalAmt = 0, taxTotal = 0;

        const calculationResult = refundCalculation ?? await this.calcService.calculateTotalAmount({
            items: pdto.items,
            saleMode: pdto.saleMode,
            currency: pdto.currency,
        });

        totalAmt = calculationResult.totalAmount;
        taxTotal = calculationResult.totalTaxAmount;
        taxesFromItems = calculationResult.taxes;

        items = calculationResult.items.map((ci) => this.paymentItemMapper.toEntity(ci));


        const p = new Payment();

        p.type = pdto.type;
        p.note = pdto.note ?? undefined;
        p.currency = pdto.currency;
        p.totalAmount = totalAmt;
        p.taxAmount = taxTotal;
        p.items = items;
        p.customerAccountId = customerAccountId;

        p.activeSessionId = activeSessionId;
        p.failOnPaymentChannelFailure = pdto.failOnPaymentChannelFailure ?? false;
        // p.customerAccountName = customerAccount.name;
        p.billingAddressId = pdto.billingAddressId ?? customerAccount.defaultAddressId;
        p.refundRequestId = pdto.refundRequestId;
        p.paymentStatus = 'INITIATED';
        p.taxes = TaxCalculationUtil.mergeTaxesByPercent(taxesFromItems).map((a) => this.paymentTaxMapper.toEntity(a));
        p.includeInReportDigestion = true;

        await this.applySnapshots(p, customerAccount);
        return p;
    }

    private validatePaymentNotes(pdto: PaymentInitDTO): void {
        const notes = [pdto.note, ...(pdto.items ?? []).map((item) => item?.note)];
        if (notes.some((note) => note != null &&
            (typeof note !== 'string' || note.length > MAX_PAYMENT_NOTE_LENGTH))) {
            throw new BadRequestException(
                `Payment notes cannot exceed ${MAX_PAYMENT_NOTE_LENGTH} characters`,
            );
        }
    }



    async cancelPayment(id: string) {
        let payment = await this.findPaymentByIdRaw(id);
        if (!payment) {
            throw new NotFoundException('Payment not found');
        }
        this.assertPaymentIsNotResolved(payment);
        await this.paymentOperationManagementService.cancelPaymentOperationsByPaymentId(
            id,
        );
        payment.paymentStatus = 'FAILED';
        payment.errorStatus = 'CANCELLED';
        payment = await this.paymentrepo.save(payment);
        const dto = this.paymentMapper.toDto(payment);
        this.paymentStream.next(dto);
        return dto;
    }

    private assertPaymentIsNotResolved(payment: Payment) {
        if (
            payment.paymentStatus === 'COMPLETED' ||
            payment.paymentStatus === 'FAILED'
        ) {
            throw new Error(
                'Payment is already resolved and cannot be cancelled again.',
            );
        }
    }


    async hasOngoingPaymentOperations(paymentId: string): Promise<boolean> {
        return await this.paymentOperationManagementService.hasOngoingPaymentOperations(paymentId);
    }

    async startPaymentOperation(
        id: string,
        captureInfo: PaymentCaptureInfoDTO,
    ) {
        let payment = await this.findPaymentByIdRaw(id, true);
        if (!payment) {
            throw new NotFoundException('Payment not found');
        }
        this.assertPaymentIsNotResolved(payment);

        // const paymentItems = this.paymentItemMapper.toDto(payment.items); //await this.findItems(id);
        // const paymentTaxes = this.paymentTaxMapper.toDto(payment.taxes); //await this.findTaxes(id);

        const result =
            await this.paymentOperationManagementService.startPaymentOperation({
                ...this.paymentMapper.toFullDto(payment),
                captureInfo: captureInfo,
            });
        payment.paymentStatus = 'WAITING';
        payment = await this.paymentrepo.save(payment);
        const dto = this.paymentMapper.toDto(payment);
        this.paymentStream.next(dto);
        return result;
    }


    async updatePaymentByOperationStatuses(id: string, validatePaymentOperationsInChannelWrapServices = false) {
        const key = id + '_' + validatePaymentOperationsInChannelWrapServices;
        if (this.updatePaymentByOperationStatusesMap.get(key)) {
            return await this.updatePaymentByOperationStatusesMap.get(key);
        }
        const inflght = this.updatePaymentByOperationStatusesRaw(id, validatePaymentOperationsInChannelWrapServices);
        this.updatePaymentByOperationStatusesMap.set(key, inflght);
        inflght.finally(() => {
            this.updatePaymentByOperationStatusesMap.delete(key);
        });
        return await inflght;
    }

    // Güncellenmiş ödeme operasyon durumlarına göre ödemeyi günceller
    // checkOperations=false: operasyon durumları zaten güncel (cron'dan geliyorsa)
    // checkOperations=true: önce operasyonları güncelle, sonra ödemeyi kontrol et (webhook'tan geliyorsa)
    async updatePaymentByOperationStatusesRaw(id: string, validatePaymentOperationsInChannelWrapServices = false) {

        let payment = await this.findPaymentByIdRaw(id);
        if (!payment) {
            throw new NotFoundException('Payment not found');
        }

        if (
            (payment.paymentStatus === 'COMPLETED') ||
            (payment.paymentStatus === 'FAILED')
        ) {
            return this.paymentMapper.toDto(payment);
        }

        if (validatePaymentOperationsInChannelWrapServices) {
            await this.paymentOperationManagementService.checkAndUpdateOperationStatuses(
                id,
            );
        }

        // Toplam ödenen veya yetkilendirilen miktarı hesapla
        const paidAmount =
            await this.paymentOperationManagementService.totalPaidOrAuthorizedOf(
                id,
            );

        // Açık faturalar confirmOpenPayment ile tamamlanır, otomatik tamamlama engellenir
        if (!(payment.openPayment) && (paidAmount >= payment.totalAmount)) {
            payment.paymentStatus = 'COMPLETED';
        }



        if (payment.paymentStatus === 'COMPLETED') {
            // Ödeme tamamlandıysa, yetkilendirilmiş ödemeleri tetikle
            payment = await this.paymentrepo.save(payment);
            await this.paymentOperationManagementService.firePaymentOperationsByPaymentId(
                id,
            );
            await this.onPaymentCompleted(payment);

        } else {

            /**
             * Eğer fail olan ödeme varsa
             * - failOnPaymentChannelFailure = true ise payment FAILED olur
             * - failOnPaymentChannelFailure = false ise payment INITIATED olur
             * Eğer fail olan ödeme yoksa, ya da yukarıdaki sebepten dolayı 
             * ödeme INITIATED ve ya WAITING ise, ve PAYMENT_EXPIRE_MS süre 
             * boyunca beklediyse, payment FAILED olur ve 
             * errorStatus = EXPIRED olur.
             */
            const hasFailedOperations = await this.paymentOperationManagementService.hasFailedPaymentOperations(id);
            // exec(`kdialog --msgbox "Payment ${id} has failed operations: ${hasFailedOperations}"`);
            if (hasFailedOperations) {
                if (payment.failOnPaymentChannelFailure) {
                    payment.paymentStatus = 'FAILED';
                } else if (!(await this.paymentOperationManagementService.hasOngoingPaymentOperations(id))) {
                    // aktif bir operasyon yoksa, payment INITIATED olur. (WAITING ise zaten bekliyor demektir)
                    payment.paymentStatus = "INITIATED";
                }

            } else if (((payment.paymentStatus === 'WAITING') || (payment.paymentStatus === 'INITIATED')) && !payment.openPayment && payment.type !== 'REFUND' && payment.createdAt && ((new Date().getTime() - payment.createdAt.getTime()) > this.PAYMENT_EXPIRE_MS)) {
                // Eğer açık faturya ya da iade değilse ve uzun süredir bekliyorsa, payment FAILED olur ve errorStatus = EXPIRED olur.
                // Eğer payment INITIATED veya WAITING ise ve PAYMENT_EXPIRE_MS süresinden uzun beklediyse, payment FAILED olur ve errorStatus = EXPIRED olur.
                // bir süredir bekleyen ödemeler FAILED olarak işaretlenir. Bu süre PAYMENT_EXPIRE_MS ile değiştirilebilir. (ms cinsinden)
                payment.paymentStatus = 'FAILED';
                payment.errorStatus = "EXPIRED";

                // Diğer WAITING payment operasyonlarını iptal et. (cancelPaymentOperationsByPaymentId)
                await this.paymentOperationManagementService.cancelPaymentOperationsByPaymentId(id);
            }
            payment = await this.paymentrepo.save(payment);

        }

        const dto = this.paymentMapper.toDto(payment);
        this.paymentStream.next(dto);
        return dto;
    }

    // Ödeme COMPLETED olduğunda çalışacak ortak yan etkiler: seller order/transaction üretimi,
    // rapor digestion kuyruğuna ekleme, tamamlandı eventi ve ilgili hesaplara webhook bildirimi.
    async onPaymentCompleted(payment: Payment) {
        const key = payment.id;
        if (this.onPaymentCompletedInflightMap.get(key)) {
            return await this.onPaymentCompletedInflightMap.get(key);
        }
        const inflight = this.onPaymentCompletedRaw(payment);
        this.onPaymentCompletedInflightMap.set(key, inflight);
        return await this.onPaymentCompletedInflightMap.get(key);
    }


    async onPaymentCompletedRaw(payment: Payment) {
        if (payment.onCompletedEventTriggered) {
            return;
        }
        payment.onCompletedEventTriggered = true;
        await this.paymentrepo.save(payment);

        await this.postPaymentOperation(payment);
        const fullDto = await this.findPaymentById(payment.id, true) as PaymentFullDTO;
        this.reportDigestionService.insertPaymentToReportDigestionQueue(fullDto);
        this.eventSenderService.sendPaymentCompletedEvent(fullDto);
        // Alıcı hesabına webhook bildirim gönder
        const accountIds = new Set<Optional<string>>([payment.customerAccountId, ...fullDto.items.map(i => i.sellerAccountId)]);
        for (const accountId of accountIds) {
            if (accountId) {
                this.webhookDispatchService.send(accountId, 'PAYMENT_COMPLETED', {
                    paymentId: payment.id,
                    accountId: accountId,
                }).catch((err) => {
                    //TODO: Webhook'ları hem logla hem de başarısızları etiketleyerek sakla. Payloadlar ayrı entity olacak ve cronla tekrar gönderilmeye çalışılacak.
                    console.error('Webhook dispatch error (PAYMENT_COMPLETED):', err)
                });
            }
        }

        payment.onCompletedEventEmitCompleted = true;
        await this.paymentrepo.save(payment);
    }

    async handlePaymentOperationStatusUpdated(operationId: string) {
        await this.paymentOperationManagementService.checkAndUpdateOperationStatusByOpId(operationId);
        const operation =
            await this.paymentOperationManagementService.findOperationById(
                operationId,
            );
        if (!operation) {
            throw new NotFoundException('Payment operation not found');
        }

        // validatePaymentOperationsInChannelWrapServices=false: operasyon zaten yukarıda güncellendi
        await this.updatePaymentByOperationStatuses(operation.paymentId, false);
    }

    /**
     * Browser return point after a channel payment page: refreshes the payment from the channel
     * and returns the frontend URL to redirect to. A failed check still returns the user with
     * the last known status; the frontend re-checks the payment anyway.
     */
    async resolveOperationReturnUrl(operationRecordId: string): Promise<string> {
        const operation =
            await this.paymentOperationManagementService.findOperationRecordById(operationRecordId);
        if (!operation?.returnUrl) {
            throw new NotFoundException('Payment operation not found');
        }
        let status: string;
        try {
            // FIXME: updatePaymentByOperationStatuses may return undefined, need to handle that case explicitly
            status = (await this.updatePaymentByOperationStatuses(operation.paymentId, true))!.paymentStatus;
        } catch (error) {
            console.error(`Error checking payment ${operation.paymentId} on return:`, error);
            status = (await this.findPaymentByIdRaw(operation.paymentId))?.paymentStatus ?? 'WAITING';
        }
        return this.paymentOperationManagementService.buildReturnTarget(operation, status);
    }

    async confirmOpenPayment(paymentId: string, sellerAccountId: string): Promise<PaymentDTO> {
        let payment = await this.findPaymentByIdRaw(paymentId, true);
        if (!payment) {
            throw new NotFoundException('Payment not found');
        }
        if (!payment.openPayment) {
            throw new BadRequestException('This payment is not an open payment');
        }
        if (payment.paymentStatus !== 'WAITING') {
            throw new BadRequestException('Open payment is already resolved');
        }

        // Yetki kontrolü: satıcı ya müşteri (komisyon) ya da items içinde sellerAccountId (hakediş)
        const isCustomer = payment.customerAccountId === sellerAccountId;
        const isSeller = payment.items?.some((i) => i.sellerAccountId === sellerAccountId);
        if (!isCustomer && !isSeller) {
            throw new ForbiddenException('You are not authorized to confirm this payment');
        }

        payment.paymentStatus = 'COMPLETED';
        payment = await this.paymentrepo.save(payment);
        const dto = this.paymentMapper.toDto(payment);
        this.paymentStream.next(dto);

        await this.postPaymentOperation(payment);

        // Tüm SellerPaymentOrders'ı ve payment'ı kapat
        await this.sellerPaymentOrderService.closeOpenPaymentOrders(payment.id);
        payment.openPayment = false;
        await this.paymentrepo.save(payment);

        if (payment.includeInReportDigestion) {
            const fullDto = await this.findPaymentById(payment.id, true) as PaymentFullDTO;
            this.reportDigestionService.insertPaymentToReportDigestionQueue(fullDto);
            const accountIds = new Set<Optional<string>>([payment.customerAccountId, ...fullDto.items.map(i => i.sellerAccountId)]);
            for (const accountId of accountIds) {
                if (accountId) {
                    this.webhookDispatchService.send(accountId, 'PAYMENT_COMPLETED', {
                        paymentId: payment.id,
                        accountId: accountId,
                    }).catch((err) => {
                        console.error('Webhook dispatch error (PAYMENT_COMPLETED / openPayment):', err);
                    });
                }
            }
        }

        return dto;
    }

    // ─────────────────────────────────────────────────────────────
    // Fatura payment'ını doğrudan entity olarak oluşturur.
    // init() bypass edilir: komisyon hesabı yapılmaz, event gönderilmez,
    // includeInReportDigestion = false olarak işaretlenir.
    // ─────────────────────────────────────────────────────────────
    public async createBillingPayment(params: {
        customerAccountId: string;
        sellerAccountId: string;
        totalAmount: number;
        currency: string;
        itemId: string;
        itemName: string;
        taxRate: number;
    }): Promise<Payment> {
        const { customerAccountId, sellerAccountId, totalAmount, currency, itemId, itemName, taxRate } = params;

        const taxDto = TaxCalculationUtil.generateTaxDto(taxRate.toString(), totalAmount, taxRate, null);
        const taxAmount = taxDto.taxAmount;

        const unTaxAmount = taxDto.untaxAmount;

        const item = new PostralPaymentItem();
        item.itemId = itemId;
        item.name = itemName;
        item.quantity = 1;
        item.totalAmount = totalAmount;
        item.unitAmount = totalAmount;
        item.originalUnitAmount = totalAmount;
        item.taxPercent = taxRate;
        item.taxAmount = taxAmount;
        item.unTaxAmount = unTaxAmount;
        item.sellerAccountId = sellerAccountId;
        // item.sellerAccountName = '';
        item.variation = '';
        item.entityGroup = "";
        item.entityName = "";
        item.entityId = "";
        item.unit = 'ITEM';

        const payment = new Payment();
        payment.type = 'PURCHASE';
        payment.currency = currency;
        payment.totalAmount = totalAmount;
        payment.taxAmount = taxAmount;
        payment.customerAccountId = customerAccountId;
        // payment.customerAccountName = '';
        payment.paymentStatus = 'WAITING';
        payment.openPayment = true;
        payment.includeInReportDigestion = false;
        payment.items = [item];
        payment.taxes = [];
        // Snapshotların oluşturulması için customerAccount ve billingAddress alınır
        const customerAccount = await this.accountService.fetchOne(customerAccountId);
        if (!customerAccount) {
            throw new NotFoundException(`Customer account ${customerAccountId} not found for billing payment`);
        }
        await this.applySnapshots(payment, customerAccount);

        // generateSellerPaymentOrders kayıtlı entity'yi kullanır; snapshot ID'leri mapper'larda
        // relation nesnelerinden okunur (TypeORM save sonrası FK property'lerini doldurmaz).
        // Billing bu metodu `paymentService.transaction(manager)` üzerinden çağırır; bağlı klonda
        // repository'ler ve bağlı servisler aynı transaction'da çalışır.
        const saved = await this.paymentrepo.save(payment);
        // await this.generateAccountPaymentTransactions(saved.id);
        await this.paymentOperationManagementService.createOpenPaymentOperation(saved.id, totalAmount, currency);
        await this.generateSellerPaymentOrders(saved);
        // await this.accountPaymentTransactionService.fromPayment(this.paymentMapper.toFullDto(saved));
        return saved;
    }

    public async failPaymentIfSetFailFieldTrue(paymentId: string) {
        const field = await this.paymentrepo.update({
            id: paymentId,
            failOnPaymentChannelFailure: true,
        }, {
            errorStatus: 'FAILED',
            paymentStatus: 'FAILED',
        });
        return field.affected && field.affected > 0;
    }


    /**
     * Ödemeye müşteri hesap/adres snapshot'larını ve her item için satıcı snapshot'larını bağlar.
     * Kayıt cascade ile yapılır; snapshot ID'leri relation nesnelerinden okunmalıdır.
     */
    async applySnapshots(p: Payment, customerAccount: AccountDTO) {
        await this.applyItemSellerSnapshots(p.items);
        await this.applyAccountSnapshot(customerAccount, p);
        await this.applyAddressSnapshot(p, customerAccount);
    }

    /**
     * Fatura adresi verilmemişse müşterinin varsayılan adresi kullanılır
     * (ör. faturalama sekansındaki komisyon/hakediş ödemeleri).
     */
    async applyAddressSnapshot(p: Payment, customerAccount?: AccountDTO) {
        let addressId = p.billingAddressId || customerAccount?.defaultAddressId;
        if (!addressId && p.customerAccountId) {
            const account = await this.accountService.fetchOne(p.customerAccountId);
            addressId = account?.defaultAddressId;
        }
        if (!addressId) {
            throw new BadRequestException('Valid billing address ID is required for payment init');
        }
        const address = await this.addressService.fetchOne(addressId);
        if (!address) {
            throw new NotFoundException('Billing address not found');
        }

        p.billingAddressId = addressId;
        p.customerSnapshotAddress = this.invoiceAddressMapper.toEntityFromAccountAddress(address);
    }

    async applyAccountSnapshot(customerAccount: AccountDTO, p: Payment) {
        p.customerSnapshotAccount = this.invoiceAccountMapper.toEntityFromNormalAccount(customerAccount, true);
    }

    async applyItemSellerSnapshots(items: PostralPaymentItem[]) {
        const realAccountMapByRealId = new Map<string, AccountDTO>();
        const realAddressMapByAccountId = new Map<string, AccountAddressDto>();
        for (const item of items) {
            if (!item.sellerAccountId) {
                throw new BadRequestException(`Seller account ID is required for item ${item.itemId}`);
            }

            if (!realAccountMapByRealId.has(item.sellerAccountId)) {
                const itemSellerAccount = await this.accountService.fetchOne(item.sellerAccountId);
                if (!itemSellerAccount) {
                    throw new NotFoundException(`Seller account not found for item ${item.itemId}`);
                }
                realAccountMapByRealId.set(item.sellerAccountId, itemSellerAccount);
            }

            const itemSellerAccount = realAccountMapByRealId.get(item.sellerAccountId)!;
            item.sellerSnapshotAccount = await this.invoiceAccountMapper.toEntityFromNormalAccount(itemSellerAccount, true);

            if (!itemSellerAccount.defaultAddressId) {
                throw new BadRequestException(`Seller account ${item.sellerAccountId} does not have a default address`);
            }

            if (!realAddressMapByAccountId.has(item.sellerAccountId)) {
                const sellerDefaultAddress = await this.addressService.fetchOne(itemSellerAccount.defaultAddressId);
                if (!sellerDefaultAddress) {
                    throw new NotFoundException(`Seller default address not found for item ${item.itemId}`);
                }
                realAddressMapByAccountId.set(item.sellerAccountId, sellerDefaultAddress);
            }

            const sellerDefaultAddress = realAddressMapByAccountId.get(item.sellerAccountId)!;
            const sellerSnapshotAddress = await this.invoiceAddressMapper.toEntityFromAccountAddress(sellerDefaultAddress);
            item.sellerSnapshotAddress = sellerSnapshotAddress;
        }
    }
}
