import { PaymentSearchService } from './payment-search.service';

describe('PaymentSearchService access', () => {
    const buyer = { id: 'u', roles: [] } as any;
    const admin = { id: 'a', roles: ['ADMIN'] } as any;
    const repo = { find: jest.fn() };
    let service: PaymentSearchService;
    const where = () => repo.find.mock.calls[0][0].where;

    beforeEach(() => {
        repo.find.mockReset().mockResolvedValue([]);
        service = new PaymentSearchService(
            repo as any, {} as any, {} as any, {} as any, {} as any,
            { fetchUserAccountIds: jest.fn().mockResolvedValue(['mine', 'mine-2']) } as any,
        );
    });

    it('refuses anonymous searches and the admin side for non-admins', async () => {
        await expect(service.findAll({ searchSide: 'ADMIN' } as any)).rejects.toThrow('Unauthorized');
        await expect(service.findAll({ searchSide: 'ADMIN' } as any, buyer)).rejects.toThrow('Only admins');
        expect(repo.find).not.toHaveBeenCalled();
    });

    it('limits a search to the accounts of the user', async () => {
        await service.findAll({} as any, buyer);
        expect(where().customerAccountId.value).toEqual(['mine', 'mine-2']);
    });

    it('keeps only the requested accounts the user can see', async () => {
        await service.findAll({ customerAccountId: 'other,mine' } as any, buyer);
        expect(where().customerAccountId.value).toEqual(['mine']);
        await expect(service.findAll({ customerAccountId: 'other' } as any, buyer)).rejects.toThrow('No access');
    });

    it('lets admins search all payments or chosen customers', async () => {
        await service.findAll({ searchSide: 'ADMIN' } as any, admin);
        expect(where()).toEqual({});
        repo.find.mockClear();
        await service.findAll({ searchSide: 'ADMIN', customerAccountId: 'x,y' } as any, admin);
        expect(where().customerAccountId.value).toEqual(['x', 'y']);
    });
});
