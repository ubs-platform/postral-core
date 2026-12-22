import { firstValueFrom, Subject } from 'rxjs';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { PaymentController } from './payment.controller';

describe('PaymentController access', () => {
    const user = { id: 'u', roles: [] } as any;
    let ps: any;
    let authUtil: any;
    let controller: PaymentController;

    beforeEach(() => {
        const denied = jest.fn().mockRejectedValue(new ForbiddenException('denied'));
        ps = {
            failPaymentIfSetFailFieldTrue: jest.fn(),
            startPaymentOperation: jest.fn(),
            cancelPayment: jest.fn(),
            confirmOpenPayment: jest.fn(),
            updatePaymentByOperationStatuses: jest.fn(),
            findPaymentById: jest.fn(),
            findItems: jest.fn(),
            findTaxes: jest.fn(),
            paymentStream: new Subject(),
        };
        authUtil = { checkUserEntityOwnership: jest.fn().mockRejectedValue(new UnauthorizedException('not owner')) };
        controller = new PaymentController(
            ps, {} as any, {} as any, {} as any, {} as any, authUtil,
            { assertCanPay: denied, assertCanView: denied } as any,
        );
    });

    it('does nothing to a payment the user may not access', async () => {
        const id = { id: 'p' };
        for (const call of [
            () => controller.startOperation(id, {} as any, { ip: '' } as any, user),
            () => controller.cancelPayment(id, user),
            () => controller.checkOperation(id, user),
            () => controller.fetchPaymentInformation(id, user),
            () => controller.fetchPaymentFull(id, user),
            () => controller.fetchItems(id, user),
            () => controller.fetchTaxes(id, user),
        ]) {
            await expect(call()).rejects.toThrow('denied');
        }
        for (const method of Object.values(ps).filter((m: any) => m.mock) as jest.Mock[]) {
            expect(method).not.toHaveBeenCalled();
        }
    });

    it('confirms an open payment only for an account the user can edit', async () => {
        await expect(controller.confirmOpenPayment({ id: 'p' }, {} as any, user)).rejects.toThrow('required');
        await expect(controller.confirmOpenPayment({ id: 'p' }, { sellerAccountId: 's' }, user)).rejects.toThrow('not owner');
        expect(authUtil.checkUserEntityOwnership.mock.calls[0].slice(0, 4)).toEqual(['EDIT', user, undefined, { id: 's' }]);
        expect(ps.confirmOpenPayment).not.toHaveBeenCalled();
    });

    it('streams only a change signal, without payment data', async () => {
        const event = firstValueFrom(await controller.streamPaymentStatus({ id: 'p' }));
        ps.paymentStream.next({ id: 'other' });
        ps.paymentStream.next({ id: 'p', customerAccountName: 'Ali', totalAmount: 5 });
        expect(await event).toEqual({ data: { id: 'p' } });
    });
});
