import { of } from 'rxjs';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { EntityOwnershipService } from '@ubs-platform/users-microservice-helper';
import { Payment, SellerPaymentOrder } from '@tk-postral/postral-entities';
import { SellerPaymentOrderSearchService } from './transaction-search.service';
import { TransactionMapper } from '../mapper/transaction.mapper';
import { AccountMapper } from '../mapper/account.mapper';
import { AccountService } from './account.service';
import { AuthUtilService } from './auth-util.service';

describe('Seller order external platform metadata', () => {
    const orders = { find: jest.fn(), findOneBy: jest.fn(), findOne: jest.fn() };
    const payments = { find: jest.fn() };
    const admin = { id: 'admin', roles: ['ADMIN'] } as any;
    const seller = { id: 'seller', roles: [] } as any;
    let service: SellerPaymentOrderSearchService;

    beforeEach(async () => {
        jest.clearAllMocks();
        const module = await Test.createTestingModule({
            providers: [
                SellerPaymentOrderSearchService,
                { provide: getRepositoryToken(SellerPaymentOrder), useValue: orders },
                { provide: getRepositoryToken(Payment), useValue: payments },
                { provide: TransactionMapper, useValue: { toDto: order => ({ ...order }) } },
                { provide: EntityOwnershipService, useValue: { searchOwnershipEntityIdsByUser: () => of(['mine', 'mine-2']) } },
                { provide: AccountMapper, useValue: {} },
                { provide: AccountService, useValue: {} },
                { provide: AuthUtilService, useValue: {} },
            ],
        }).compile();
        service = module.get(SellerPaymentOrderSearchService);
        payments.find.mockResolvedValue([
            { id: 'external', externalPlatformId: 'platform' },
            { id: 'normal' },
        ]);
    });

    it('marks only external orders with one batched parent-payment lookup', async () => {
        orders.find.mockResolvedValue([
            { id: 'order-1', paymentId: 'external' },
            { id: 'order-2', paymentId: 'normal' },
            { id: 'order-3', paymentId: 'external' },
        ]);
        const result = await service.findAll({ admin: 'true' }, admin);
        expect(result.map(order => order.externalPlatformId)).toEqual(['platform', undefined, 'platform']);
        expect(payments.find).toHaveBeenCalledTimes(1);
        expect(payments.find).toHaveBeenCalledWith(expect.objectContaining({
            select: ['id', 'externalPlatformId'], loadEagerRelations: false,
        }));
    });

    it('includes external metadata in seller-order detail', async () => {
        orders.findOneBy.mockResolvedValue({ id: 'order', paymentId: 'external' });
        expect(await service.fetchById('order', admin)).toMatchObject({ externalPlatformId: 'platform' });
    });

    it('does not query parent payments for empty lists', async () => {
        orders.find.mockResolvedValue([]);
        expect(await service.findAll({ admin: 'true' }, admin)).toEqual([]);
        expect(payments.find).not.toHaveBeenCalled();
    });

    describe('access', () => {
        const searchedAccounts = () => orders.find.mock.calls[0][0].where[0].targetAccountId.value;
        beforeEach(() => orders.find.mockResolvedValue([]));

        it('refuses anonymous searches and admin mode for non-admins', async () => {
            await expect(service.findAll({ admin: 'true' })).rejects.toThrow('Unauthorized');
            await expect(service.findAll({ admin: 'true' }, seller)).rejects.toThrow('Only admins');
            expect(orders.find).not.toHaveBeenCalled();
        });

        it('limits a search to the accounts of the user', async () => {
            await service.findAll({ admin: 'false' }, seller);
            expect(searchedAccounts()).toEqual(['mine', 'mine-2']);
        });

        it('drops requested accounts the user cannot see', async () => {
            await service.findAll({ admin: 'false', targetAccountIds: 'other,mine' }, seller);
            expect(searchedAccounts()).toEqual(['mine']);
        });

        it('matches nothing when only foreign accounts are requested', async () => {
            await service.findAll({ admin: 'false', targetAccountIds: 'other' }, seller);
            expect(searchedAccounts()).toEqual([]);
        });

        it('applies the id filter', async () => {
            await service.findAll({ admin: 'true', id: 'o1' }, admin);
            expect(orders.find.mock.calls[0][0].where[0]).toEqual({ id: 'o1' });
        });

        it('returns a single order only to its seller', async () => {
            orders.findOneBy.mockResolvedValue({ id: 'o', paymentId: 'normal', targetAccountId: 'mine' });
            expect(await service.fetchById('o', seller)).toMatchObject({ id: 'o' });
            orders.findOneBy.mockResolvedValue({ id: 'o', paymentId: 'normal', targetAccountId: 'other' });
            await expect(service.fetchById('o', seller)).rejects.toThrow('not found');
        });
    });
});
