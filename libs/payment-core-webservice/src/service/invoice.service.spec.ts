import { FindOperator } from 'typeorm';
import { of } from 'rxjs';
import { InvoiceService } from './invoice.service';

describe('InvoiceService access rules', () => {
    const user = { id: 'u1', roles: [] } as any;
    const invoice = { id: 'i1', finalized: false, sellerSnapshotAccount: { realAccountId: 'seller' } };
    let repo: any;
    let owned: boolean;
    let accountIds: string[];
    let ownership: any;
    let service: InvoiceService;

    beforeEach(() => {
        owned = false;
        accountIds = [];
        repo = {
            findOne: jest.fn().mockResolvedValue(invoice),
            find: jest.fn().mockResolvedValue([]),
            save: jest.fn(async (e) => e),
            remove: jest.fn(),
            manager: {
                findOne: jest.fn().mockResolvedValue({ id: 'o1', targetAccountId: 'seller' }),
                transaction: jest.fn(),
            },
        };
        ownership = { hasOwnership: jest.fn(() => of(owned)) };
        service = new InvoiceService(
            repo,
            { toDto: (e: any) => ({ ...e }) } as any,
            { emit: jest.fn() } as any,
            ownership,
            { send: jest.fn().mockResolvedValue(undefined) } as any,
            { fetchUserAccountIds: jest.fn(async () => accountIds) } as any,
        );
    });

    it.each([
        ['create', () => service.create({ sellerPaymentOrderId: 'o1' } as any, user)],
        ['createFromTransaction', () => service.createFromTransaction('o1', user)],
        ['update', () => service.update('i1', { notes: 'x' }, user)],
        ['delete', () => service.delete('i1', user)],
        ['finalize', () => service.finalize('i1', user)],
    ])('%s is refused for an account the user does not own', async (_name, action) => {
        await expect(action()).rejects.toThrow('does not have access');
        expect(repo.save).not.toHaveBeenCalled();
        expect(repo.remove).not.toHaveBeenCalled();
        expect(repo.manager.transaction).not.toHaveBeenCalled();
    });

    it('refuses an invoice without a seller account instead of checking an empty id', async () => {
        owned = true;
        repo.findOne.mockResolvedValue({ id: 'i1', finalized: false });
        await expect(service.finalize('i1', user)).rejects.toThrow('no seller account');
        expect(ownership.hasOwnership).not.toHaveBeenCalled();
    });

    it('shows sellers their invoices and customers only finalized ones', async () => {
        accountIds = ['a1'];
        await service.findByIdForUser('i1', user);
        const [seller, customer] = repo.findOne.mock.calls[0][0].where;
        expect(seller).toMatchObject({ id: 'i1', sellerSnapshotAccount: { realAccountId: expect.any(FindOperator) } });
        expect(seller.finalized).toBeUndefined();
        expect(customer).toMatchObject({ id: 'i1', finalized: true, customerSnapshotAccount: expect.anything() });
    });

    it('never searches with an ignorable null when the user has no accounts', async () => {
        await service.findAllForUser({}, user);
        await service.findByIdForUser('i1', user);
        for (const [options] of [repo.find.mock.calls[0], repo.findOne.mock.calls[0]]) {
            expect(options.where).toHaveLength(1);
            expect(options.where[0].id).toBeInstanceOf(FindOperator);
            expect(options.where[0].id.value).toEqual([]);
        }
    });

    it('lets admins read every invoice', async () => {
        await service.findByIdForUser('i1', { id: 'a', roles: ['ADMIN'] } as any);
        expect(repo.findOne.mock.calls[0][0].where).toEqual([{ id: 'i1' }]);
    });
});
