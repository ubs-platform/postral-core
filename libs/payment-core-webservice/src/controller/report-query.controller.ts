import { BadRequestException, Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ReportQueryCrudService } from '../service/report-query.service';
import { ReportService } from '../service/report.service';
import { ReportAccessService } from '../service/report-access.service';
import { ReportQueryDTO, ReportQuerySearchDTO } from '@tk-postral/payment-common';
import { BaseCrudController, CrudControllerConfig } from '@ubs-platform/crud-base';
import { ReportQuery } from '@tk-postral/postral-entities';
import { CurrentUser, JwtAuthGuard } from '@ubs-platform/users-microservice-helper';
import { Optional } from '@ubs-platform/crud-base-common/utils';
import { UserAuthBackendDTO } from '@ubs-platform/users-common';

@Controller('report-query')
@CrudControllerConfig({ authorization: { ALL: { needsAuthenticated: true } } })
export class ReportQueryController extends BaseCrudController<
    ReportQuery,
    string,
    ReportQueryDTO,
    ReportQueryDTO,
    ReportQuerySearchDTO
> {
    constructor(
        protected readonly service: ReportQueryCrudService,
        private readonly reportService: ReportService,
        private readonly access: ReportAccessService,
    ) {
        super(service);
    }

    @Get(':id/reports')
    @UseGuards(JwtAuthGuard)
    async getReports(@Param('id') id: string, @CurrentUser() user: UserAuthBackendDTO) {
        await this.access.assertCanViewQuery(id, user);
        return this.reportService.findByQueryId(id);
    }

    @Get(':id/reports/_search')
    @UseGuards(JwtAuthGuard)
    async searchReports(
        @Param('id') id: string,
        @CurrentUser() user: UserAuthBackendDTO,
        @Query('page') page?: number,
        @Query('size') size?: number,
        @Query('hideArchived') hideArchived?: string,
    ) {
        await this.access.assertCanViewQuery(id, user);
        return this.reportService.searchByQueryId(id, page, size, hideArchived === 'true');
    }

    async checkUser(operation: 'ADD' | 'EDIT' | 'REMOVE' | 'GETALL' | 'GETID', user: Optional<UserAuthBackendDTO>, queriesAndPaths: Optional<{ [key: string]: any; }>, body: Optional<ReportQueryDTO>): Promise<void> {
        // Body is only present for ADD and EDIT operations, so we only need to check for those
        if (operation === "ADD" || operation === "EDIT") {
            if (
                !user?.roles?.includes('ADMIN') &&
                body?.reportType !== "SELLER") {
                throw new BadRequestException('Only admin can create or edit non-seller report queries');
            }

            if (body?.reportType === "PLATFORM_SELLER" && body.dateGrouping !== "DAILY") {
                throw new BadRequestException('Platform-Seller report queries must have DAILY date grouping, because it will used for generating invoices to sellers.');
            }

            if (operation === "EDIT" && body?.reportType === "SELLER" && !body.ownerAccountId) {
                throw new BadRequestException('Seller report queries must have an owner account ID.');
            }
        }

        if (operation === 'GETID') {
            await this.access.assertCanViewQuery(queriesAndPaths?.id, user!);
        }
        if (operation === 'REMOVE') {
            await this.access.assertCanEditQuery(queriesAndPaths?.id, user!);
        }
        if (operation === 'EDIT') {
            // Hem kayıtlı sorgunun hem de yeni bağlanacağı hesabın kullanıcıya ait olması gerekir
            await this.access.assertCanEditQuery(body?.id!, user!);
        }
        if (operation === 'ADD' || operation === 'EDIT') {
            await this.access.assertCanAssignAccount(body!, user!);
        }
    }
}

