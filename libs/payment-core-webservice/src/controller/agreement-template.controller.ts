import {
    Body,
    Controller,
    Delete,
    Get,
    Param,
    Post,
    Put,
    Query,
    UseGuards,
} from '@nestjs/common';
import {
    AgreementRenderRequestDTO,
    AgreementTemplateDTO,
    AgreementTemplateResolveDTO,
    AgreementTemplateSearchDTO,
    RenderedAgreementDTO,
} from '@tk-postral/payment-common';
import { SearchResult } from '@ubs-platform/crud-base-common';
import { CurrentUser, JwtAuthGuard } from '@ubs-platform/users-microservice-helper';
import { UserAuthBackendDTO } from '@ubs-platform/users-common';
import { Roles, RolesGuard } from '@ubs-platform/users-roles';
import { AgreementTemplateService } from '../service/agreement-template.service';
import { AgreementRenderService } from '../service/agreement-render.service';

const ADMIN_ROLES = ['ADMIN', 'POSTRAL-ADMIN'];

@Controller('agreement-template')
export class AgreementTemplateController {
    constructor(
        private readonly service: AgreementTemplateService,
        private readonly renderService: AgreementRenderService,
    ) {}

    /**
     * Satışa uyan yayımlanmış metinleri alıcı/satıcı/ürün bilgileriyle doldurur.
     * Alıcı hesabının sahibi olmayan kullanıcıya kişisel bilgi içeren metin dönmez.
     */
    @Post('render')
    @UseGuards(JwtAuthGuard)
    render(
        @Body() request: AgreementRenderRequestDTO,
        @CurrentUser() user: UserAuthBackendDTO,
    ): Promise<RenderedAgreementDTO[]> {
        return this.renderService.renderForUser(request, user);
    }

    @Get('_search')
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(ADMIN_ROLES)
    search(@Query() query: AgreementTemplateSearchDTO): Promise<SearchResult<AgreementTemplateDTO>> {
        return this.service.search(query);
    }

    /** Public — yayımlanmış metinler satış öncesinde alıcıya gösterilir. */
    @Get('resolve')
    resolve(@Query() query: AgreementTemplateResolveDTO): Promise<AgreementTemplateDTO> {
        return this.service.resolve(query);
    }

    @Get(':id')
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(ADMIN_ROLES)
    getById(@Param('id') id: string): Promise<AgreementTemplateDTO> {
        return this.service.getById(id);
    }

    @Post()
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(ADMIN_ROLES)
    create(@Body() dto: AgreementTemplateDTO): Promise<AgreementTemplateDTO> {
        return this.service.createDraft(dto);
    }

    @Put(':id')
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(ADMIN_ROLES)
    update(@Param('id') id: string, @Body() dto: AgreementTemplateDTO): Promise<AgreementTemplateDTO> {
        return this.service.updateDraft(id, dto);
    }

    @Delete(':id')
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(ADMIN_ROLES)
    async remove(@Param('id') id: string): Promise<void> {
        await this.service.removeDraft(id);
    }

    @Post(':id/publish')
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(ADMIN_ROLES)
    publish(@Param('id') id: string): Promise<AgreementTemplateDTO> {
        return this.service.publish(id);
    }

    @Post(':id/archive')
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(ADMIN_ROLES)
    archive(@Param('id') id: string): Promise<AgreementTemplateDTO> {
        return this.service.archive(id);
    }

    @Post(':id/copy')
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(ADMIN_ROLES)
    copy(@Param('id') id: string): Promise<AgreementTemplateDTO> {
        return this.service.copyToDraft(id);
    }
}
