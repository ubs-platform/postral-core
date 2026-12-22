import { ConflictException } from '@nestjs/common';
import { ReportService } from './report.service';

describe('ReportService.reportReconstruct', () => {
    const setup = (affected: number) => {
        const report = { id: 'r', periodLabel: '2026-01-01', currency: 'TRY', archived: false, query: { ownerAccountId: 'a' } };
        const repo = { findOne: jest.fn(async () => ({ ...report })), update: jest.fn(async () => ({ affected })) };
        const digestion = {
            findOrCreateByQuery: jest.fn(async () => ({ id: 'new' })),
            insertPaymentToReportDigestionSingle: jest.fn(),
        };
        const service: any = Object.assign(Object.create(ReportService.prototype), {
            reportRepo: repo,
            reportPaymentRelationRepo: { find: async () => [{ paymentId: 'p', accountId: 'a' }] },
            reportDigestionService: digestion,
        });
        return { repo, digestion, run: () => service.reportReconstruct({ reportId: 'r' }) };
    };

    it('archives an unbilled report and queues its payments for the new one', async () => {
        const { repo, digestion, run } = setup(1);
        await run();
        const [where, change] = repo.update.mock.calls[0] as any[];
        expect(where).toMatchObject({ id: 'r', archived: false, billedAt: { type: 'isNull' } });
        expect(change).toEqual({ archived: true, periodLabel: expect.stringMatching(/^2026-01-01_OLD_\d+$/) });
        expect(digestion.findOrCreateByQuery).toHaveBeenCalledWith(expect.anything(), '2026-01-01', 'TRY');
        expect(digestion.insertPaymentToReportDigestionSingle).toHaveBeenCalledWith('new', 'p', 'a');
    });

    it('creates nothing when the report is already billed', async () => {
        const { digestion, run } = setup(0);
        await expect(run()).rejects.toBeInstanceOf(ConflictException);
        expect(digestion.findOrCreateByQuery).not.toHaveBeenCalled();
    });
});
