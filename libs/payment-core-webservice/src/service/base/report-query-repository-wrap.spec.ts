import { ReportQueryRepositoryWrap } from './report-query-repository-wrap';

describe('ReportQueryRepositoryWrap', () => {
    const daily = { ownerAccountId: 'a', currency: 'TRY', reportType: 'SELLER', dateGrouping: 'DAILY' } as any;
    const setup = (duplicate: boolean) => {
        const manager = {
            findOne: jest.fn(async () => ({ id: 'a' })),
            existsBy: jest.fn(async () => duplicate),
            save: jest.fn(async (_: unknown, query: any) => query),
        };
        const repo = { save: jest.fn(async (q: any) => q), manager: { transaction: (run: any) => run(manager) } };
        return { manager, repo, wrap: new ReportQueryRepositoryWrap(repo as any) };
    };

    it.each(['SELLER', 'PLATFORM_SELLER'])('refuses a second daily %s query', async (reportType) => {
        const { manager, wrap } = setup(true);
        await expect(wrap.saveModel({ ...daily, reportType })).rejects.toThrow('already has a daily');
        expect(manager.save).not.toHaveBeenCalled();
    });

    it('locks the account and does not count the edited query itself', async () => {
        const { manager, wrap } = setup(false);
        await wrap.saveModel({ ...daily, id: 'q' });
        expect((manager.findOne.mock.calls[0] as any[])[1].lock).toEqual({ mode: 'pessimistic_write' });
        expect((manager.existsBy.mock.calls[0] as any[])[1]).toMatchObject({ ...daily, id: { type: 'not', value: 'q' } });
        expect(manager.save).toHaveBeenCalledTimes(1);
    });

    it.each([{ dateGrouping: 'MONTHLY' }, { reportType: 'PLATFORM' }, { currency: undefined }])(
        'does not restrict queries that are never billed: %p',
        async (change) => {
            const { repo, wrap } = setup(true);
            await wrap.saveModel({ ...daily, ...change });
            expect(repo.save).toHaveBeenCalledTimes(1);
        },
    );
});
