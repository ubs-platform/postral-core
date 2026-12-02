import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Report, ReportExpense, ReportPaymentRelation, ReportQuery } from '@tk-postral/postral-entities';
import { AdminSettingsDto } from '@tk-postral/payment-common';
import { BillingService } from './billing.service';
import { AdminSettingsService } from './admin-settings.service';
import { PaymentService } from './payment.service';

describe('Platform billing account', () => {
    it('does not bill the platform account to itself but still handles a separate platform seller', async () => {
        const builder = {
            select: jest.fn().mockReturnThis(), where: jest.fn().mockReturnThis(), andWhere: jest.fn().mockReturnThis(),
            getRawMany: jest.fn().mockResolvedValue([{ ownerAccountId: 'platform' }, { ownerAccountId: 'own-seller' }]),
        };
        const reports = {
            select: jest.fn().mockReturnThis(), innerJoin: jest.fn().mockReturnThis(),
            where: jest.fn().mockReturnThis(), andWhere: jest.fn().mockReturnThis(),
            getRawMany: jest.fn().mockResolvedValue([]),
        };
        const module = await Test.createTestingModule({ providers: [
            BillingService,
            { provide: getRepositoryToken(Report), useValue: { createQueryBuilder: () => reports } },
            { provide: getRepositoryToken(ReportQuery), useValue: { createQueryBuilder: () => builder } },
            { provide: getRepositoryToken(ReportPaymentRelation), useValue: {} },
            { provide: getRepositoryToken(ReportExpense), useValue: {} },
            { provide: AdminSettingsService, useValue: {} },
            { provide: PaymentService, useValue: {} },
        ] }).compile();
        const service = module.get(BillingService);
        await service.runBilling(Object.assign(new AdminSettingsDto(), { billingAccountId: 'platform' }));
        expect(reports.where).toHaveBeenCalledTimes(1);
        expect(reports.where).toHaveBeenCalledWith('rq.ownerAccountId = :ownerAccountId', { ownerAccountId: 'own-seller' });
    });

    it('keeps billing other sellers and earnings when one commission billing fails', async () => {
        const builder = {
            select: jest.fn().mockReturnThis(), where: jest.fn().mockReturnThis(), andWhere: jest.fn().mockReturnThis(),
            getRawMany: jest.fn().mockResolvedValue([{ ownerAccountId: 'seller-a' }, { ownerAccountId: 'seller-b' }]),
        };
        const module = await Test.createTestingModule({ providers: [
            BillingService,
            { provide: getRepositoryToken(Report), useValue: {} },
            { provide: getRepositoryToken(ReportQuery), useValue: { createQueryBuilder: () => builder } },
            { provide: getRepositoryToken(ReportPaymentRelation), useValue: {} },
            { provide: getRepositoryToken(ReportExpense), useValue: {} },
            { provide: AdminSettingsService, useValue: {} },
            { provide: PaymentService, useValue: {} },
        ] }).compile();
        const service = module.get(BillingService) as any;
        jest.spyOn(service, 'getDistinctUnbilledCurrencies').mockResolvedValue(['TRY']);
        const commission = jest.spyOn(service, 'createCommissionBillingForSeller')
            .mockImplementation(async (sellerId: unknown) => {
                if (sellerId === 'seller-a') throw new Error('missing default address');
            });
        const earnings = jest.spyOn(service, 'createEarningsBillingForSeller').mockResolvedValue(undefined);
        const settings = Object.assign(new AdminSettingsDto(), { billingAccountId: 'platform' });

        await expect(service.runBilling(settings, 'THROW')).rejects.toThrow(/1 failure.*seller-a.*missing default address/);
        expect(commission).toHaveBeenCalledWith('seller-b', 'TRY', settings);
        expect(earnings).toHaveBeenCalledWith('seller-a', 'TRY', settings);
        expect(earnings).toHaveBeenCalledWith('seller-b', 'TRY', settings);

        await expect(service.runBilling(settings)).resolves.toBeUndefined();
    });
});
