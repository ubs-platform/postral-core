import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ReportQueryDTO } from '@tk-postral/payment-common';
import { Report, ReportQuery } from '@tk-postral/postral-entities';
import { Capability, UserAuthBackendDTO } from '@ubs-platform/users-common';
import { In, Repository } from 'typeorm';
import { isPostralAdmin } from './agreement-render.service';
import { AuthUtilService } from './auth-util.service';

const EDITORS = [[Capability.OWNER], [Capability.EDIT]];

/**
 * Raporlara kimin erişebileceğine karar verir. Yöneticiler hepsini, diğer kullanıcılar yalnızca
 * kendi hesaplarının SELLER raporlarını görür; platform raporları yöneticiye özeldir.
 */
@Injectable()
export class ReportAccessService {
    constructor(
        @InjectRepository(Report) private readonly reports: Repository<Report>,
        @InjectRepository(ReportQuery) private readonly queries: Repository<ReportQuery>,
        private readonly authUtil: AuthUtilService,
    ) {}

    assertAdmin(user: UserAuthBackendDTO): void {
        if (!isPostralAdmin(user)) {
            throw new ForbiddenException('Only admins can do this');
        }
    }

    /** Verilen raporlardan kullanıcının görebildikleri; diğerleri sessizce elenir. */
    async visibleReportIds(reportIds: string[], user: UserAuthBackendDTO): Promise<string[]> {
        if (!Array.isArray(reportIds) || reportIds.some((id) => typeof id !== 'string')) {
            throw new BadRequestException('reportIds must be a list of report ids');
        }
        if (!reportIds.length || isPostralAdmin(user)) {
            return reportIds;
        }
        const accountIds = await this.authUtil.fetchUserAccountIds(user.id);
        const visible = await this.reports.find({
            select: { id: true },
            where: { id: In(reportIds), reportType: 'SELLER', query: { ownerAccountId: In(accountIds) } },
            loadEagerRelations: false,
        });
        return visible.map((report) => report.id);
    }

    async assertCanViewReport(reportId: string, user: UserAuthBackendDTO): Promise<void> {
        const exists = (await this.visibleReportIds([reportId], user)).length > 0;
        if (!exists) {
            throw new NotFoundException('Report not found');
        }
    }

    async assertCanViewQuery(queryId: string, user: UserAuthBackendDTO): Promise<void> {
        await this.assertQuery(queryId, user);
    }

    /** Kayıtlı sorguyu değiştirmek veya silmek için hesapta düzenleme yetkisi gerekir. */
    async assertCanEditQuery(queryId: string, user: UserAuthBackendDTO): Promise<void> {
        await this.assertQuery(queryId, user, EDITORS);
    }

    /** Sorgu yalnızca kullanıcının düzenleyebildiği bir hesaba bağlanabilir. */
    async assertCanAssignAccount(query: ReportQueryDTO, user: UserAuthBackendDTO): Promise<void> {
        if (isPostralAdmin(user)) {
            return;
        }
        if (!query.ownerAccountId) {
            throw new BadRequestException('Seller report queries must have an owner account ID.');
        }
        if (!(await this.authUtil.fetchUserAccountIds(user.id, EDITORS)).includes(query.ownerAccountId)) {
            throw new ForbiddenException('You cannot configure reports for this account');
        }
    }

    private async assertQuery(queryId: string, user: UserAuthBackendDTO, capabilities?: number[][]): Promise<void> {
        const query = queryId ? await this.queries.findOne({ where: { id: queryId } }) : null;
        if (query && isPostralAdmin(user)) {
            return;
        }
        if (query?.ownerAccountId && query.reportType === 'SELLER') {
            const accountIds = await this.authUtil.fetchUserAccountIds(user.id, capabilities);
            if (accountIds.includes(query.ownerAccountId)) {
                return;
            }
        }
        throw new NotFoundException('Report query not found');
    }
}
