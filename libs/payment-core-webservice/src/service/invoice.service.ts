import {
    Injectable,
    NotFoundException,
    BadRequestException,
    ConflictException,
    Inject,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import { ClientKafka } from '@nestjs/microservices';
import { Invoice, SellerPaymentOrder } from '@tk-postral/postral-entities';
import { InvoiceMapper } from '../mapper/invoice.mapper';
import {
    InvoiceCreateDTO,
    InvoiceDTO,
    InvoiceSearchDTO,
    InvoiceSearchPaginationDTO,
    InvoiceUpdateDTO,
} from '@tk-postral/payment-common';
import { UnauthorizedException } from '@nestjs/common';
import * as fs from 'fs/promises';
import * as path from 'path';
import { SearchResult } from '@ubs-platform/crud-base-common';
import { TypeormSearchUtil } from './base/typeorm-search-util';
import { PostralConstants } from '../util/consts';
import { lastValueFrom } from 'rxjs';
import { EntityOwnershipService } from '@ubs-platform/users-microservice-helper';
import { Capability, UserAuthBackendDTO } from '@ubs-platform/users-common';
import { WebhookDispatchService } from './webhook-dispatch.service';
import { AuthUtilService } from './auth-util.service';

@Injectable()
export class InvoiceService {
    constructor(
        @InjectRepository(Invoice)
        private readonly invoiceRepo: Repository<Invoice>,
        private readonly invoiceMapper: InvoiceMapper,
        @Inject('MICROSERVICE_CLIENT') private kfk: ClientKafka,
        private readonly eoService: EntityOwnershipService,
        private readonly webhookDispatchService: WebhookDispatchService,
        private readonly authUtilService: AuthUtilService,
    ) { }

    async assertSellerIsOwner(user: UserAuthBackendDTO, accountId: string | undefined) {
        if (!accountId) {
            // Boş id ile sorgulamak, kullanıcının herhangi bir hesabıyla eşleşebilirdi.
            throw new UnauthorizedException('Invoice has no seller account');
        }
        const sellerIncludes = await lastValueFrom(
            this.eoService.hasOwnership({
                entityGroup: PostralConstants.ENTITY_GROUP_POSTRAL,
                entityName: PostralConstants.ENTITY_NAME_ACCOUNT,
                // capabilityAtLeastOne: ['OWNER', 'EDITOR'],
                requestedCapabilities: [[Capability.OWNER], [Capability.EDIT]],
                userId: user.id,
                entityId: accountId,
            })
        );

        if (!sellerIncludes) {
            throw new UnauthorizedException('User does not have access to the seller account');
        }
    }

    private async emitInvoiceUpdatedEvent(sellerPaymentOrderId: string) {
        if (!sellerPaymentOrderId) return;

        const invoices = await this.invoiceRepo.find({
            where: { sellerPaymentOrderId },
        });

        const invoiceCount = invoices.length;
        const hasFinalizedInvoice = invoices.some((inv) => inv.finalized);

        this.kfk.emit('postral/invoice-updated', {
            sellerPaymentOrderId,
            invoiceCount,
            hasFinalizedInvoice,
        });
    }

    /**
     * Yeni fatura kaydı oluşturur. Taraflar istekten değil, siparişten alınır.
     */
    async create(createDto: InvoiceCreateDTO, user: UserAuthBackendDTO): Promise<InvoiceDTO> {
        if (!createDto?.sellerPaymentOrderId) {
            throw new BadRequestException('sellerPaymentOrderId belirtilmelidir');
        }
        const { invoice, created } = await this.createDraft(createDto.sellerPaymentOrderId, user, createDto);
        if (!created) {
            throw new ConflictException('A draft invoice already exists for this order');
        }

        const sellerAccountId = await this.findSellerAccountId(createDto.sellerPaymentOrderId);
        this.webhookDispatchService.send(sellerAccountId, 'INVOICE_UPLOADED', {
            invoiceId: invoice.id,
            accountId: sellerAccountId,
        }).catch((err) => console.error('Webhook dispatch error (INVOICE_UPLOADED):', err));

        return invoice;
    }

    /**
     * Sipariş için taslak fatura oluşturur. Taslak zaten varsa onu döner; böylece isteği
     * tekrarlayan bir istemci ikinci bir taslak oluşturmaz.
     */
    async createFromTransaction(sellerPaymentOrderId: string, user: UserAuthBackendDTO): Promise<InvoiceDTO> {
        return (await this.createDraft(sellerPaymentOrderId, user)).invoice;
    }

    private async createDraft(
        sellerPaymentOrderId: string,
        user: UserAuthBackendDTO,
        fields: Pick<InvoiceCreateDTO, 'invoiceNumber' | 'invoiceDate' | 'notes'> = {},
    ): Promise<{ invoice: InvoiceDTO; created: boolean }> {
        await this.assertSellerIsOwner(user, await this.findSellerAccountId(sellerPaymentOrderId));

        const draft = await this.invoiceMapper.toEntityFromTransaction(sellerPaymentOrderId, user.id);
        draft.invoiceNumber = fields.invoiceNumber ?? draft.invoiceNumber;
        draft.invoiceDate = fields.invoiceDate ?? draft.invoiceDate;
        draft.notes = fields.notes ?? draft.notes;

        const result = await this.invoiceRepo.manager.transaction(async (manager) => {
            const existing = await this.lockOrderInvoices(manager, sellerPaymentOrderId);
            if (existing.some((invoice) => invoice.finalized)) {
                throw new ConflictException('A finalized invoice already exists for this order');
            }
            if (existing.length) {
                return { id: existing[0].id, created: false };
            }
            return { id: (await manager.save(draft)).id, created: true };
        });

        if (result.created) {
            await this.emitInvoiceUpdatedEvent(sellerPaymentOrderId);
        }
        return { invoice: await this.findById(result.id), created: result.created };
    }

    private async findSellerAccountId(sellerPaymentOrderId: string): Promise<string> {
        const order = await this.invoiceRepo.manager.findOne(SellerPaymentOrder, {
            where: { id: sellerPaymentOrderId },
            loadEagerRelations: false,
        });
        if (!order) {
            throw new NotFoundException('Transaction not found');
        }
        return order.targetAccountId;
    }

    /**
     * Siparişi kilitleyip faturalarını (en eski önce) döner. Aynı siparişin eşzamanlı fatura
     * işlemleri bu kilitte sıraya girer. Faturalar da kilitli okunur, çünkü normal okuma
     * beklenen işlemin yazdıklarını göstermeyebilir.
     */
    private async lockOrderInvoices(manager: EntityManager, sellerPaymentOrderId: string): Promise<Invoice[]> {
        await manager.findOne(SellerPaymentOrder, {
            where: { id: sellerPaymentOrderId },
            loadEagerRelations: false,
            lock: { mode: 'pessimistic_write' },
        });
        return manager.find(Invoice, {
            where: { sellerPaymentOrderId },
            order: { createdAt: 'ASC' },
            loadEagerRelations: false,
            lock: { mode: 'pessimistic_write' },
        });
    }

    /**
     * ID'ye göre fatura getirir
     */
    async findById(id: string): Promise<InvoiceDTO> {
        const invoice = await this.invoiceRepo.findOne({ where: { id } });

        if (!invoice) {
            throw new NotFoundException(`Invoice with id ${id} not found`);
        }

        return this.invoiceMapper.toDto(invoice);
    }

    /**
     * Kullanıcının görebildiği faturayı getirir: satıcı kendi faturalarını, müşteri yalnızca
     * kesinleşmiş olanları, ADMIN hepsini görür.
     */
    async findByIdForUser(id: string, user: UserAuthBackendDTO): Promise<InvoiceDTO> {
        const clauses = await this.whereClause({}, this.unlessAdmin(user));
        const invoice = await this.invoiceRepo.findOne({
            // Koşulun kendi `id`si (hiçbir kayda uymayan) istenen id'yi ezmeli, tersi değil.
            where: clauses.map((clause) => ({ id, ...clause })),
        });
        if (!invoice) {
            throw new NotFoundException(`Invoice with id ${id} not found`);
        }
        return this.invoiceMapper.toDto(invoice);
    }

    async findAllForUser(search: InvoiceSearchDTO, user: UserAuthBackendDTO): Promise<InvoiceDTO[]> {
        return this.findAll(search, this.unlessAdmin(user));
    }

    private unlessAdmin(user: UserAuthBackendDTO): UserAuthBackendDTO | undefined {
        return user.roles?.includes('ADMIN') ? undefined : user;
    }

    /**
     * PaymentId'ye göre faturaları listeler
     */
    async findByPaymentId(paymentId: string): Promise<InvoiceDTO[]> {
        const invoices = await this.invoiceRepo.find({
            where: { paymentId },
            order: { createdAt: 'DESC' },
        });

        return invoices.map((inv) => this.invoiceMapper.toDto(inv));
    }

    /**
     * sellerPaymentOrderId'ye göre faturaları listeler
     */
    async findBysellerPaymentOrderId(sellerPaymentOrderId: string): Promise<InvoiceDTO[]> {
        const invoices = await this.invoiceRepo.find({
            where: { sellerPaymentOrderId },
            order: { createdAt: 'DESC' },
        });

        return invoices.map((inv) => this.invoiceMapper.toDto(inv));
    }

    async update(id: string, updateDto: InvoiceUpdateDTO, user: UserAuthBackendDTO): Promise<InvoiceDTO> {
        const invoice = await this.invoiceRepo.findOne({ where: { id } });

        if (!invoice) {
            throw new NotFoundException(`Invoice with id ${id} not found`);
        }
        await this.assertSellerIsOwner(user, invoice.sellerSnapshotAccount?.realAccountId);
        if (invoice.finalized) {
            throw new BadRequestException('Cannot update a finalized invoice');
        }
        // Todo: İyimser kilit mekanizması, updated date ya da revisionCount ile yapılabilir...
        // const updateDtoUpdateTime = updateDto. ? updateDto.updatedAt.getTime() : null;
        // if (invoice.updatedAt && invoice.updatedAt.getTime() > updateDtoUpdateTime) {
        //     throw new BadRequestException('Invoice has already been updated at the current time');
        // }
        if (updateDto.invoiceNumber !== undefined) {
            invoice.invoiceNumber = updateDto.invoiceNumber;
        }
        if (updateDto.invoiceDate !== undefined) {
            invoice.invoiceDate = updateDto.invoiceDate;
        }
        // if (updateDto.status !== undefined) {
        //     invoice.status = updateDto.status;
        // }
        if (updateDto.notes !== undefined) {
            invoice.notes = updateDto.notes;
        }

        const updated = await this.invoiceRepo.save(invoice);
        return this.invoiceMapper.toDto(updated);
    }

    /**
     * Faturayı siler (hem veritabanından hem de dosya sisteminden)
     */
    async delete(id: string, user: UserAuthBackendDTO): Promise<void> {
        if (!id) {
            throw new BadRequestException('Invoice id must be provided');
        }
        const invoice = await this.invoiceRepo.findOne({ where: { id } });
        if (!invoice) {
            throw new NotFoundException(`Invoice with id ${id} not found`);
        }
        await this.assertSellerIsOwner(user, invoice.sellerSnapshotAccount?.realAccountId);
        if (invoice.finalized) {
            throw new BadRequestException('Kesinleştirilmiş fatura silinemez');
        }

        // TODO: Dosya silme işlemi için dosya servisine event atacağız. şimdilik kalsın
        // // Önce dosyayı silmeyi dene (optional - hata olursa da devam edebiliriz)
        // try {
        //     await fs.unlink(invoice.filePath);
        // } catch (error: any) {
        //     console.warn(`Could not delete file at ${invoice.filePath}:`, error);
        //     // Dosya silinemese bile veritabanı kaydını sileceğiz
        // }

        await this.invoiceRepo.remove(invoice);

        if (invoice.sellerPaymentOrderId) {
            await this.emitInvoiceUpdatedEvent(invoice.sellerPaymentOrderId);
        }
    }

    /**
     * 
     * @param search 
     * @param user Kullanıcının erişebileceği faturaları filtrelemek için opsiyonel user parametresi ekledik. Eğer user sağlanırsa, kullanıcının erişebileceği hesaplara göre filtreleme yapılır. Eğer sağlanmazsa, tüm faturalar döndürülür (admin gibi durumlar için).
     * @returns 
     */
    async findAll(search: InvoiceSearchDTO, user?: UserAuthBackendDTO): Promise<InvoiceDTO[]> {
        const where = await this.whereClause(search, user);
        const invoices = await this.invoiceRepo.find({
            where,
            order: { createdAt: 'DESC' },
        });

        return invoices.map((inv) => this.invoiceMapper.toDto(inv));
    }

    async search(
        search: InvoiceSearchPaginationDTO,
        user?: UserAuthBackendDTO,
    ): Promise<SearchResult<InvoiceDTO>> {
        const where = await this.whereClause(search, user);
        const sortKey = search.sortBy || 'createdAt';
        const sortOrder = search.sortRotation || 'desc';
        return (
            await TypeormSearchUtil.modelSearch<Invoice>(
                this.invoiceRepo,
                search.size,
                search.page,
                { [sortKey]: sortOrder },
                [
                    'customerSnapshotAddress',
                    'sellerSnapshotAddress',
                    'sellerSnapshotAddress',
                    'sellerSnapshotAccount',
                ],
                where,
            )
        ).map((p) => this.invoiceMapper.toDto(p));
    }

    async whereClause(search: InvoiceSearchDTO, user?: UserAuthBackendDTO): Promise<any[]> {
        const orClauses: any[] = [{}];
        const where: any = {};
        const accountIds: string[] = [];

        if (user) {
            const sellerAccountIds = await this.authUtilService.fetchUserAccountIds(user.id, [[Capability.OWNER], [Capability.EDIT]]);

            accountIds.push(...sellerAccountIds);
            if (accountIds.length === 0) {
                // Kullanıcının erişebileceği hiçbir hesap yoksa, boş result döndürelim.
                return [{ id: In([]) }]; // Hiçbir kayda uymaz. TypeORM `null` koşulunu yok saydığı için null kullanılamaz.
            }
            orClauses.splice(0, 1, {
                sellerSnapshotAccount: {
                    realAccountId: In(accountIds),
                }
            }, {
                customerSnapshotAccount: {
                    realAccountId: In(accountIds),
                },
                finalized: true
            });

        }
        if (search.finalized !== undefined) {
            where.finalized =
                (search.finalized === 'true') || (search.finalized === true);
        }

        if (search.paymentId) {
            where.paymentId = search.paymentId;
        }
        if (search.sellerPaymentOrderId) {
            where.sellerPaymentOrderId = search.sellerPaymentOrderId;
        }
        if (search.invoiceNumber) {
            where.invoiceNumber = search.invoiceNumber;
        }
        return orClauses.map((clause) => {
            const mergedClause = { ...clause, ...where };
            if (clause.customerSnapshotAccount) {
                // Müşteri olarak fatura getirilirken finalized getirsin. taslakları görmesine gerek yok.
                mergedClause.finalized = true;
            }
            return mergedClause;
        });
    }

    async finalize(id: string, user: UserAuthBackendDTO): Promise<InvoiceDTO> {
        const invoice = await this.invoiceRepo.findOne({ where: { id } });
        if (!invoice) {
            throw new NotFoundException(`Invoice with id ${id} not found`);
        }
        const sellerAccountId = invoice.sellerSnapshotAccount?.realAccountId;
        await this.assertSellerIsOwner(user, sellerAccountId);

        const sellerPaymentOrderId = invoice.sellerPaymentOrderId;
        const changed = await this.invoiceRepo.manager.transaction(async (manager) => {
            const finalized = sellerPaymentOrderId
                ? (await this.lockOrderInvoices(manager, sellerPaymentOrderId)).filter((other) => other.finalized)
                : [];
            if (finalized.some((other) => other.id === id)) {
                return false;
            }
            if (finalized.length) {
                throw new ConflictException('A finalized invoice already exists for this order');
            }
            const result = await manager.update(Invoice, { id, finalized: false }, { finalized: true });
            return !!result.affected;
        });

        // Event ve webhook commit sonrasında gönderilir; aksi halde alıcılar eski durumu okuyabilir.
        if (changed) {
            if (sellerPaymentOrderId) {
                await this.emitInvoiceUpdatedEvent(sellerPaymentOrderId);
            }
            this.webhookDispatchService.send(sellerAccountId!, 'INVOICE_FINALIZED', {
                invoiceId: id,
                accountId: sellerAccountId!,
            }).catch((err) => console.error('Webhook dispatch error (INVOICE_FINALIZED):', err));
        }
        return this.findById(id);
    }
}
