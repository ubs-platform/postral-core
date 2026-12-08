import {
    Body,
    Controller,
    Delete,
    Get,
    Param,
    Post,
    Put,
    Query,
    UnauthorizedException,
    UseGuards,
} from '@nestjs/common';
import { AgreementTemplateDTO, AgreementTemplateSearchDTO } from '@tk-postral/payment-common';
import { SearchResult } from '@ubs-platform/crud-base-common';
import { CurrentUser, JwtAuthGuard } from '@ubs-platform/users-microservice-helper';
import { UserAuthBackendDTO } from '@ubs-platform/users-common';
import { AgreementTemplateService } from '../service/agreement-template.service';
import { isPostralAdmin } from '../service/agreement-render.service';
import { AuthUtilService } from '../service/auth-util.service';
import { PostralConstants } from '../util/consts';

/**
 * Satıcının kendi hesabının satışlarında gösterilecek metinleri yazması.
 * Okuma için hesapta görüntüleme, değişiklik için düzenleme yetkisi gerekir.
 * Satıcı yayımlayamaz; taslağı incelemeye gönderir ve yönetici yayımlar.
 */
@Controller('agreement-template/seller/:accountId')
@UseGuards(JwtAuthGuard)
export class SellerAgreementTemplateController {
    constructor(
        private readonly service: AgreementTemplateService,
        private readonly authUtil: AuthUtilService,
    ) {}

    @Get('templates/_search')
    async search(
        @Param('accountId') accountId: string,
        @Query() query: AgreementTemplateSearchDTO,
        @CurrentUser() user: UserAuthBackendDTO,
    ): Promise<SearchResult<AgreementTemplateDTO>> {
        await this.assertAccess(accountId, user, 'GETID');
        return this.service.searchForSeller(accountId, query);
    }

    /** Başlangıç olarak kopyalanabilecek, yayındaki platform metinleri */
    @Get('platform-templates/_search')
    async searchPlatform(
        @Param('accountId') accountId: string,
        @Query() query: AgreementTemplateSearchDTO,
        @CurrentUser() user: UserAuthBackendDTO,
    ): Promise<SearchResult<AgreementTemplateDTO>> {
        await this.assertAccess(accountId, user, 'GETID');
        return this.service.searchPlatformTemplates(query);
    }

    @Get('templates/:id')
    async getById(
        @Param('accountId') accountId: string,
        @Param('id') id: string,
        @CurrentUser() user: UserAuthBackendDTO,
    ): Promise<AgreementTemplateDTO> {
        await this.assertAccess(accountId, user, 'GETID');
        return this.service.getForSeller(accountId, id);
    }

    @Post('templates')
    async create(
        @Param('accountId') accountId: string,
        @Body() dto: AgreementTemplateDTO,
        @CurrentUser() user: UserAuthBackendDTO,
    ): Promise<AgreementTemplateDTO> {
        await this.assertAccess(accountId, user, 'EDIT');
        return this.service.createSellerDraft(accountId, dto);
    }

    @Put('templates/:id')
    async update(
        @Param('accountId') accountId: string,
        @Param('id') id: string,
        @Body() dto: AgreementTemplateDTO,
        @CurrentUser() user: UserAuthBackendDTO,
    ): Promise<AgreementTemplateDTO> {
        await this.assertAccess(accountId, user, 'EDIT');
        return this.service.updateSellerDraft(accountId, id, dto);
    }

    @Delete('templates/:id')
    async remove(
        @Param('accountId') accountId: string,
        @Param('id') id: string,
        @CurrentUser() user: UserAuthBackendDTO,
    ): Promise<void> {
        await this.assertAccess(accountId, user, 'EDIT');
        await this.service.removeSellerDraft(accountId, id);
    }

    @Post('templates/:id/submit')
    async submit(
        @Param('accountId') accountId: string,
        @Param('id') id: string,
        @CurrentUser() user: UserAuthBackendDTO,
    ): Promise<AgreementTemplateDTO> {
        await this.assertAccess(accountId, user, 'EDIT');
        return this.service.submitForReview(accountId, id);
    }

    @Post('templates/:id/withdraw')
    async withdraw(
        @Param('accountId') accountId: string,
        @Param('id') id: string,
        @CurrentUser() user: UserAuthBackendDTO,
    ): Promise<AgreementTemplateDTO> {
        await this.assertAccess(accountId, user, 'EDIT');
        return this.service.withdrawReview(accountId, id);
    }

    @Post('templates/:id/archive')
    async archive(
        @Param('accountId') accountId: string,
        @Param('id') id: string,
        @CurrentUser() user: UserAuthBackendDTO,
    ): Promise<AgreementTemplateDTO> {
        await this.assertAccess(accountId, user, 'EDIT');
        return this.service.archiveForSeller(accountId, id);
    }

    /** Bu metin türünde kendi yayındaki metnini kaldırıp platformun varsayılan metnine döner. */
    @Post('use-default')
    async useDefault(
        @Param('accountId') accountId: string,
        @Body() body: { key?: string; locale?: string },
        @CurrentUser() user: UserAuthBackendDTO,
    ): Promise<{ archived: number }> {
        await this.assertAccess(accountId, user, 'EDIT');
        return { archived: await this.service.useDefaultForSeller(accountId, body?.key, body?.locale) };
    }

    /** Kendi şablonundan veya yayındaki bir platform metninden yeni taslak oluşturur. */
    @Post('templates/:id/copy')
    async copy(
        @Param('accountId') accountId: string,
        @Param('id') id: string,
        @CurrentUser() user: UserAuthBackendDTO,
    ): Promise<AgreementTemplateDTO> {
        await this.assertAccess(accountId, user, 'EDIT');
        return this.service.copyForSeller(accountId, id);
    }

    private async assertAccess(
        accountId: string,
        user: UserAuthBackendDTO,
        operation: 'GETID' | 'EDIT',
    ): Promise<void> {
        if (typeof accountId !== 'string' || !accountId.trim() || !user?.id) {
            // Ownership kontrolü kimlik veya kullanıcı yoksa geçer; burada açıkça reddedilir.
            throw new UnauthorizedException('Account access required');
        }
        if (isPostralAdmin(user)) {
            return;
        }
        await this.authUtil.checkUserEntityOwnership(
            operation,
            user,
            { id: accountId },
            { id: accountId },
            PostralConstants.ENTITY_NAME_ACCOUNT,
            'account',
        );
    }
}
