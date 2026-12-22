import { ConflictException, NotFoundException } from '@nestjs/common';
import { ReportType } from '@tk-postral/payment-common';
import { Account, ReportQuery } from '@tk-postral/postral-entities';
import { Not, Repository } from 'typeorm';
import { TypeormRepositoryWrap } from './typeorm-repository-wrap';

const BILLED_TYPES: ReportType[] = ['SELLER', 'PLATFORM_SELLER'];

/**
 * Billing, günlük SELLER ve PLATFORM_SELLER sorgularının raporlarını toplar. Aynı hesap ve para birimi
 * için ikinci bir günlük sorgu aynı satışları iki kez faturalatır; bu yüzden kaydedilmesine izin verilmez.
 */
export class ReportQueryRepositoryWrap extends TypeormRepositoryWrap<ReportQuery, string> {
    constructor(private readonly queries: Repository<ReportQuery>) {
        super(queries);
    }

    override async saveModel(query: ReportQuery): Promise<ReportQuery> {
        const { id, ownerAccountId, currency, reportType, dateGrouping } = query;
        // Para birimi olmayan sorgu hiçbir ödemeyle eşleşmez, dolayısıyla faturalanmaz
        if (dateGrouping !== 'DAILY' || !BILLED_TYPES.includes(reportType) || !ownerAccountId || !currency) {
            return super.saveModel(query);
        }
        return this.queries.manager.transaction(async (manager) => {
            // SellerReportSetupService de sorguları kontrol etmeden önce aynı hesap satırını kilitler
            const account = await manager.findOne(Account, {
                where: { id: ownerAccountId },
                select: ['id'],
                lock: { mode: 'pessimistic_write' },
            });
            if (!account) {
                throw new NotFoundException('Account not found');
            }
            const duplicate = await manager.existsBy(ReportQuery, {
                ownerAccountId, currency, reportType, dateGrouping,
                ...(id ? { id: Not(id) } : {}),
            });
            if (duplicate) {
                throw new ConflictException('This account already has a daily report query for this currency');
            }
            return manager.save(ReportQuery, query);
        });
    }
}
