import { FindOperator } from 'typeorm';
import { ReportAccessService } from '../service/report-access.service';
import { ReportQueryCrudService } from '../service/report-query.service';
import { ReportController } from './report.controller';
import { ReportQueryController } from './report-query.controller';

describe('Report access', () => {
    const queries: Record<string, any> = {
        mine: { id: 'mine', reportType: 'SELLER', ownerAccountId: 'edit' },
        viewed: { id: 'viewed', reportType: 'SELLER', ownerAccountId: 'view' },
        other: { id: 'other', reportType: 'SELLER', ownerAccountId: 'x' },
        platform: { id: 'platform', reportType: 'PLATFORM_SELLER', ownerAccountId: 'edit' },
    };
    const user = { id: 'u', roles: [] } as any;
    const admin = { id: 'a', roles: ['POSTRAL-ADMIN'] } as any;
    const authUtil = {
        fetchUserAccountIds: async (_: string, capabilities?: number[][]) =>
            capabilities ? ['edit'] : ['edit', 'view'],
    } as any;
    const reportRepo = { find: jest.fn() };
    const access = new ReportAccessService(
        reportRepo as any, { findOne: async ({ where }: any) => queries[where.id] ?? null } as any, authUtil,
    );
    const reports: any = {
        reportReconstruct: jest.fn(), fetchReportFull: jest.fn(), searchPagination: jest.fn(),
        fetchInProgressReportIds: jest.fn(async () => new Map()), findByQueryId: jest.fn(), searchByQueryId: jest.fn(),
    };
    const report = new ReportController({} as any, reports, {} as any, access);
    const query = new ReportQueryController({} as any, reports, access);

    beforeEach(() => {
        jest.clearAllMocks();
        reportRepo.find.mockResolvedValue([]);
    });

    it('requires a session on every report endpoint', () => {
        expect(Reflect.getMetadata('__guards__', ReportController)).toHaveLength(1);
    });

    it('keeps reconstruct and admin search for admins', async () => {
        await expect(report.reconstructReport({} as any, user)).rejects.toThrow('Only admins');
        await expect(report.searchReports({ admin: 'true' } as any, user)).rejects.toThrow('Only admins');
        expect(reports.reportReconstruct).not.toHaveBeenCalled();
        expect(reports.searchPagination).not.toHaveBeenCalled();
        await report.reconstructReport({} as any, admin);
        await report.searchReports({ admin: 'true' } as any, admin);
        await report.searchReports({} as any, user);
        expect(reports.reportReconstruct).toHaveBeenCalledTimes(1);
        expect(reports.searchPagination).toHaveBeenCalledTimes(2);
    });

    it('hides a report the user cannot see', async () => {
        await expect(report.getReportById('r', user)).rejects.toThrow('not found');
        expect(reports.fetchReportFull).not.toHaveBeenCalled();
    });

    it('reports progress only for visible reports', async () => {
        reportRepo.find.mockResolvedValue([{ id: 'r1' }]);
        await report.fetchInProgress({ reportIds: ['r1', 'r2'] }, user);
        expect(reports.fetchInProgressReportIds).toHaveBeenCalledWith(['r1']);
        await expect(report.fetchInProgress({} as any, user)).rejects.toThrow('must be a list');
    });

    it('opens only seller queries of own accounts', async () => {
        await query.getReports('mine', user);
        await query.getReports('viewed', user);
        await query.checkUser('GETID', user, { id: 'viewed' }, null);
        for (const id of ['other', 'platform', 'missing']) {
            await expect(query.getReports(id, user)).rejects.toThrow('not found');
            await expect(query.searchReports(id, user)).rejects.toThrow('not found');
            await expect(query.checkUser('GETID', user, { id }, null)).rejects.toThrow('not found');
        }
        await query.getReports('platform', admin);
        await expect(query.getReports('missing', admin)).rejects.toThrow('not found');
    });

    it('needs edit access to change a query and its account', async () => {
        const body = (id: string | undefined, ownerAccountId?: string) =>
            ({ id, ownerAccountId, reportType: 'SELLER', dateGrouping: 'DAILY' }) as any;
        await query.checkUser('REMOVE', user, { id: 'mine' }, null);
        await query.checkUser('EDIT', user, null, body('mine', 'edit'));
        await query.checkUser('ADD', user, null, body(undefined, 'edit'));
        for (const id of ['viewed', 'other', 'platform']) {
            await expect(query.checkUser('REMOVE', user, { id }, null)).rejects.toThrow('not found');
            await expect(query.checkUser('EDIT', user, null, body(id, 'edit'))).rejects.toThrow('not found');
        }
        await expect(query.checkUser('EDIT', user, null, body('mine', 'x'))).rejects.toThrow('cannot configure');
        await expect(query.checkUser('ADD', user, null, body(undefined, 'view'))).rejects.toThrow('cannot configure');
        await expect(query.checkUser('ADD', user, null, body(undefined))).rejects.toThrow('owner account');
    });

    it('returns no queries to a user without accounts', async () => {
        const service = new ReportQueryCrudService({} as any, {} as any, { fetchUserAccountIds: async () => [] } as any);
        const where = await service.searchParams({}, user);
        expect(where.ownerAccountId).toBeInstanceOf(FindOperator);
        expect(where.ownerAccountId.value).toEqual([]);
    });
});
