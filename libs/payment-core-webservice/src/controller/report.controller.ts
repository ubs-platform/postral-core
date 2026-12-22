import { Body, Controller, Get, Param, Post, Query, UseGuards } from "@nestjs/common";
import { ReportService } from "../service/report.service";
import { ReportQueryCrudService } from "../service/report-query.service";
import { ReportReconstructionDTO } from "@tk-postral/payment-common/dto";
import { ReportSearchDTO, ReportSearchPaginationDTO } from "@tk-postral/payment-common";
import { CurrentUser, JwtAuthGuard } from "@ubs-platform/users-microservice-helper";
import { UserAuthBackendDTO } from "@ubs-platform/users-common";
import { SellerReportSeriesSearchDTO } from "@tk-postral/payment-common";
import { SellerReportSeriesService } from "../service/seller-report-series.service";
import { ReportAccessService } from "../service/report-access.service";

@Controller('report')
@UseGuards(JwtAuthGuard)
export class ReportController {
    constructor(protected readonly service: ReportQueryCrudService,
        private readonly reportService: ReportService,
        private readonly sellerSeries: SellerReportSeriesService,
        private readonly access: ReportAccessService,) { }

    @Get('seller-series')
    async sellerReportSeries(@Query() q: SellerReportSeriesSearchDTO, @CurrentUser() user: UserAuthBackendDTO) {
        return this.sellerSeries.fetch(q, user);
    }

    @Post('reconstruct')
    async reconstructReport(@Body() body: ReportReconstructionDTO, @CurrentUser() user: UserAuthBackendDTO) {
        this.access.assertAdmin(user);
        return await this.reportService.reportReconstruct(body);
    }

    @Post('fetch-in-progress')
    async fetchInProgress(@Body() body: { reportIds: string[] }, @CurrentUser() user: UserAuthBackendDTO) {
        const reportIds = await this.access.visibleReportIds(body?.reportIds, user);
        return Object.fromEntries(await this.reportService.fetchInProgressReportIds(reportIds));
    }

    @Get(':id')
    async getReportById(@Param('id') id: string, @CurrentUser() user: UserAuthBackendDTO) {
        await this.access.assertCanViewReport(id, user);
        return await this.reportService.fetchReportFull(id);
    }

    @Get('_search') 
    async searchReports(@Query() q : ReportSearchPaginationDTO, @CurrentUser() user: UserAuthBackendDTO) {
        if (q.admin === 'true') {
            this.access.assertAdmin(user);
        }
        return await this.reportService.searchPagination(q, user);
    }
}