import { UnauthorizedException } from '@nestjs/common';
import { ItemController } from './item-controller';

describe('ItemController access', () => {
    const user = { id: 'u', roles: [] } as any;
    const admin = { id: 'a', roles: ['ADMIN'] } as any;
    const items: Record<string, any> = {
        own: { id: 'own', sellerAccountId: 'mine' },
        foreign: { id: 'foreign', sellerAccountId: 'theirs' },
        orphan: { id: 'orphan', sellerAccountId: null },
    };
    let service: any;
    let prices: any;
    let controller: ItemController;

    beforeEach(() => {
        service = {
            repo: { findOneBy: jest.fn(async ({ id }) => items[id] ?? null) },
            getIdFieldNameFromInput: (i: any) => i.id,
            edit: jest.fn(),
            remove: jest.fn(),
        };
        prices = { setDefaultPrice: jest.fn(async (p) => p), deletePrice: jest.fn() };
        const authutil = {
            checkUserEntityOwnership: jest.fn(async (_op, _user, _q, body) => {
                if (!['mine', 'mine-2'].includes(body.id)) throw new UnauthorizedException('not owner');
            }),
        };
        controller = new ItemController(service, {} as any, prices, authutil as any);
    });

    it('lets the seller change prices', async () => {
        await controller.addDefaultPrice('own', { itemId: 'foreign' } as any, user);
        expect(prices.setDefaultPrice).toHaveBeenCalledWith({ itemId: 'own' });
        await controller.deletePrice('own', 'p', user);
        expect(prices.deletePrice).toHaveBeenCalledWith('own', 'p');
    });

    it('refuses price changes on items of other sellers', async () => {
        await expect(controller.addDefaultPrice('foreign', {} as any, user)).rejects.toThrow('not owner');
        await expect(controller.deletePrice('foreign', 'p', user)).rejects.toThrow('not owner');
        await expect(controller.addDefaultPrice('missing', {} as any, user)).rejects.toThrow('not found');
        expect(prices.setDefaultPrice).not.toHaveBeenCalled();
        expect(prices.deletePrice).not.toHaveBeenCalled();
    });

    it('checks the stored seller on edit, not only the one in the request', async () => {
        await expect(controller.edit({ id: 'foreign', sellerAccountId: 'mine' } as any, user)).rejects.toThrow('not owner');
        await expect(controller.edit({ id: 'own', sellerAccountId: 'theirs' } as any, user)).rejects.toThrow('not owner');
        expect(service.edit).not.toHaveBeenCalled();
        await controller.edit({ id: 'own', sellerAccountId: 'mine-2' } as any, user);
        expect(service.edit).toHaveBeenCalledTimes(1);
    });

    it('lets only admins change items without a seller', async () => {
        await expect(controller.remove({ id: 'orphan' }, user)).rejects.toThrow('Only admins');
        await controller.remove({ id: 'orphan' }, admin);
        expect(service.remove).toHaveBeenCalledTimes(1);
    });
});
