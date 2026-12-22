import {
    BadRequestException,
    Body,
    Controller,
    Delete,
    Get,
    HttpException,
    NotFoundException,
    Param,
    Post,
    Req,
    Res,
    Sse,
    UseGuards,
} from '@nestjs/common';
import { PaymentService } from '../service/payment.service';
import {
    PaymentDTO,
    PaymentFullDTO,
    PaymentInitDTO,
    CreateExternalPlatformPaymentDTO,
} from '@tk-postral/payment-common';
import { AccountService } from '../service/account.service';
import { PaymentCaptureInfoDTO } from '@tk-postral/payment-common/dto/capture-info.dto';
import { EventPattern, MessagePattern } from '@nestjs/microservices';
import { filter, map } from 'rxjs';
import { PaymentChannelConfigService } from '../service/payment-channel-config.service';
import { exec } from 'child_process';
import { CurrentUser, JwtAuthGuard } from '@ubs-platform/users-microservice-helper';
import { UserAuthBackendDTO } from '@ubs-platform/users-common';
import { ExternalPlatformPaymentService } from '../service/external-platform-payment.service';
import { AgreementRenderService, isPostralAdmin } from '../service/agreement-render.service';
import { AuthUtilService } from '../service/auth-util.service';
import { PaymentAccessService } from '../service/payment-access.service';
import { PostralConstants } from '../util/consts';
import { FastifyReply, FastifyRequest } from 'fastify';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Controller('payment')
export class PaymentController {
    constructor(
        private ps: PaymentService,
        private as: AccountService,
        private paymentChannelConfigService: PaymentChannelConfigService,
        private externalPlatformPayments: ExternalPlatformPaymentService,
        private agreementRender: AgreementRenderService,
        private authUtil: AuthUtilService,
        private access: PaymentAccessService,
    ) { }

    /**
     * Ödeme yalnızca giriş yapmış kullanıcı tarafından, kendi hesabı adına başlatılır
     * (yöneticiler hariç). Satış metinlerinin onayı bu kullanıcıya bağlanır.
     */
    @Post()
    @UseGuards(JwtAuthGuard)
    public async initialize(
        @Body() body: PaymentInitDTO,
        @CurrentUser() user: UserAuthBackendDTO,
    ) {
        if (!body?.customerAccountId) {
            throw new BadRequestException('customerAccountId is required');
        }
        await this.as.fetchOne(body.customerAccountId);
        if (!isPostralAdmin(user)) {
            await this.authUtil.checkUserEntityOwnership(
                'GETID', user, { id: body.customerAccountId }, undefined,
                PostralConstants.ENTITY_NAME_ACCOUNT, 'account',
            );
        }
        return await this.ps.init(body, user);
    }

    @Post('external-platform')
    @UseGuards(JwtAuthGuard)
    public async createExternalPlatformPayment(
        @Body() body: CreateExternalPlatformPaymentDTO,
        @CurrentUser() user: UserAuthBackendDTO,
    ): Promise<PaymentDTO> {
        return this.externalPlatformPayments.createExternalPlatformPayment(body, user);
    }

    @Post('/:id/operation/start')
    @UseGuards(JwtAuthGuard)
    public async startOperation(
        @Param() { id }: { id: string },
        @Body() captureInfo: PaymentCaptureInfoDTO,
        @Req() request: FastifyRequest,
        @CurrentUser() user: UserAuthBackendDTO,
    ) {
        // try dışında: yetkisiz bir istek ödemeyi FAILED yapmamalı.
        await this.access.assertCanPay(id, user);
        let error: any = null;
        try {
            const isProduction = process.env.NODE_ENV === 'production';
            const paymentChList = await this.paymentChannelConfigService.fetchAll({ channelId: captureInfo.paymentChannelId, page: 0, size: 2 }, isProduction)
            if (!paymentChList.content?.length) {
                error = new BadRequestException("No payment channel found");
            }
            const paymentCh = paymentChList.content[0]
            if (!paymentCh.enabled) {
                error = new BadRequestException("Payment channel is not enabled");
            }
            if (paymentCh.devOnly && isProduction) {
                error = new BadRequestException("Payment channel is not available in production");
            }
            if (await this.ps.hasOngoingPaymentOperations(id)) {
                error = new BadRequestException("There are ongoing payment operations");
            }
            if (error) {
                await this.ps.failPaymentIfSetFailFieldTrue(id);
                throw error;
            }

            return await this.ps.startPaymentOperation(id, {
                ...captureInfo,
                buyerIp: request.ip,
            });
        } catch (error: any) {
            console.error(`Error starting payment operation for payment ${id}:`, error);
            try {
                await this.ps.failPaymentIfSetFailFieldTrue(id);
            } catch (failError) {
                console.error(`Error failing payment ${id} after failed operation start:`, failError);
            }
            if (error instanceof HttpException && error.getStatus() < 500) {
                throw error;
            }
            throw new BadRequestException(`Failed to start payment operation`);
        }
        //   return await this.ps.generateTransactions(id, captureInfo);
    }

    // Payment channels send the browser here instead of the frontend; see PaymentCaptureInfoDTO.redirectUrl.
    @Get('/operation/:operationId/return')
    public async returnFromOperation(
        @Param('operationId') operationId: string,
        @Res() reply: FastifyReply,
    ) {
        if (!UUID_PATTERN.test(operationId)) {
            throw new NotFoundException('Payment operation not found');
        }
        const target = await this.ps.resolveOperationReturnUrl(operationId);
        return reply
            .header('Cache-Control', 'no-store')
            .header('Referrer-Policy', 'no-referrer')
            .redirect(target, 302);
    }

    @Post('/:id/operation/check')
    @UseGuards(JwtAuthGuard)
    public async checkOperation(
        @Param() { id }: { id: string },
        @CurrentUser() user: UserAuthBackendDTO,
    ) {
        await this.access.assertCanView(id, user);
        // exec(`kdialog --msg "Checking payment operation for payment ${id}"`);
        return await this.ps.updatePaymentByOperationStatuses(id);
        //   return await this.ps.generateTransactions(id, captureInfo);
    }

    @Get('/:id')
    @UseGuards(JwtAuthGuard)
    public async fetchPaymentInformation(
        @Param() { id }: { id: string },
        @CurrentUser() user: UserAuthBackendDTO,
    ) {
        await this.access.assertCanView(id, user);
        return (await this.ps.findPaymentById(id, false)) as PaymentDTO;
    }

    @Get('/:id/full')
    @UseGuards(JwtAuthGuard)
    public async fetchPaymentFull(
        @Param() { id }: { id: string },
        @CurrentUser() user: UserAuthBackendDTO,
    ): Promise<PaymentFullDTO> {
        const access = await this.access.assertCanView(id, user);
        const payment = await this.ps.findPaymentById(id, true);
        return { ...payment, items: this.access.visibleItems(payment.items, access) };
    }

    /** Alıcının ödeme öncesinde onayladığı metinlerin kopyaları (alıcı, satıcı veya admin). */
    @Get('/:id/agreements')
    @UseGuards(JwtAuthGuard)
    public async fetchAgreements(
        @Param() { id }: { id: string },
        @CurrentUser() user: UserAuthBackendDTO,
    ) {
        const payment = await this.ps.findPaymentById(id, true);
        if (!payment) {
            throw new NotFoundException(`Payment with id ${id} not found`);
        }
        return this.agreementRender.findForPayment(payment, user);
    }

    @Get('/:id/item')
    @UseGuards(JwtAuthGuard)
    public async fetchItems(
        @Param() { id }: { id: string },
        @CurrentUser() user: UserAuthBackendDTO,
    ) {
        const access = await this.access.assertCanView(id, user);
        return this.access.visibleItems(await this.ps.findItems(id), access);
    }

    @Get('/:id/tax')
    @UseGuards(JwtAuthGuard)
    public async fetchTaxes(
        @Param() { id }: { id: string },
        @CurrentUser() user: UserAuthBackendDTO,
    ) {
        await this.access.assertCanView(id, user);
        return await this.ps.findTaxes(id);
    }

    @Delete('/:id')
    @UseGuards(JwtAuthGuard)
    public async cancelPayment(
        @Param() { id }: { id: string },
        @CurrentUser() user: UserAuthBackendDTO,
    ) {
        await this.access.assertCanPay(id, user);
        return await this.ps.cancelPayment(id);
    }

    /** `sellerAccountId`nin bu ödemede taraf olduğunu servis kontrol eder. */
    @Post('/:id/confirm')
    @UseGuards(JwtAuthGuard)
    public async confirmOpenPayment(
        @Param() { id }: { id: string },
        @Body() body: { sellerAccountId: string },
        @CurrentUser() user: UserAuthBackendDTO,
    ) {
        if (!body?.sellerAccountId) {
            throw new BadRequestException('sellerAccountId is required');
        }
        if (!isPostralAdmin(user)) {
            await this.authUtil.checkUserEntityOwnership(
                'EDIT', user, undefined, { id: body.sellerAccountId },
                PostralConstants.ENTITY_NAME_ACCOUNT, 'account',
            );
        }
        return await this.ps.confirmOpenPayment(id, body.sellerAccountId);
    }

    /**
     * Tarayıcının EventSource'u token gönderemediği için giriş istemez; bu yüzden yalnızca
     * "ödeme değişti" sinyali verir. İstemci durumu `operation/check` ile okur.
     */
    @Sse('/:id/operation/stream')
    public async streamPaymentStatus(@Param() { id }: { id: string }) {
        return this.ps.paymentStream.pipe(
            filter((p) => p.id === id),
            map((p) => ({ data: { id: p.id } })),
        );
    }


}
