import { PaymentAccessService } from './payment-access.service';

describe('PaymentAccessService', () => {
    const payment = {
        id: 'p',
        customerAccountId: 'customer',
        items: [{ sellerAccountId: 's1' }, { sellerAccountId: 's2' }],
    };
    const withAccounts = (...ids: string[]) => new PaymentAccessService(
        { findPaymentByIdRaw: async (id: string) => (id === 'p' ? payment : null) } as any,
        { fetchUserAccountIds: async () => ids } as any,
    );
    const user = { id: 'u', roles: [] } as any;

    it('lets the customer see every item and pay', async () => {
        const service = withAccounts('customer');
        expect(service.visibleItems(payment.items, await service.assertCanView('p', user))).toHaveLength(2);
        await expect(service.assertCanPay('p', user)).resolves.toBeUndefined();
    });

    it('lets a seller see only their own items and not pay or cancel', async () => {
        const service = withAccounts('s1');
        expect(service.visibleItems(payment.items, await service.assertCanView('p', user)))
            .toEqual([{ sellerAccountId: 's1' }]);
        await expect(service.assertCanPay('p', user)).rejects.toThrow('Only the customer');
    });

    it('hides the payment from everyone else', async () => {
        await expect(withAccounts('x').assertCanView('p', user)).rejects.toThrow('not found');
        await expect(withAccounts().assertCanPay('p', user)).rejects.toThrow('not found');
        await expect(withAccounts('x').assertCanView('missing', user)).rejects.toThrow('not found');
    });

    it.each(['ADMIN', 'POSTRAL-ADMIN'])('lets %s manage any existing payment', async (role) => {
        const service = withAccounts();
        await expect(service.assertCanPay('p', { id: 'a', roles: [role] } as any)).resolves.toBeUndefined();
        await expect(service.assertCanView('missing', { id: 'a', roles: [role] } as any)).rejects.toThrow('not found');
    });
});
