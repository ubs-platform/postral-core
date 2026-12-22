import { PaymentService } from './payment.service';

describe('PaymentService.confirmOpenPayment', () => {
    const confirm = async (accountId: string) => {
        const payment: any = {
            id: 'p', openPayment: true, paymentStatus: 'WAITING',
            customerAccountId: 'payer', items: [{ sellerAccountId: 'issuer' }],
        };
        const service: any = Object.assign(Object.create(PaymentService.prototype), {
            findPaymentByIdRaw: async () => payment,
            paymentrepo: { save: async (p: any) => p },
            paymentMapper: { toDto: (p: any) => ({ ...p }) },
            paymentStream: { next: jest.fn() },
            postPaymentOperation: jest.fn(),
            sellerPaymentOrderService: { closeOpenPaymentOrders: jest.fn() },
        });
        await service.confirmOpenPayment('p', accountId);
        return payment;
    };

    it('completes the payment for the invoicing account', async () => {
        expect(await confirm('issuer')).toMatchObject({ paymentStatus: 'COMPLETED', openPayment: false });
    });

    it.each(['payer', 'stranger'])('rejects the %s account', async (accountId) => {
        await expect(confirm(accountId)).rejects.toThrow('not authorized');
    });
});
