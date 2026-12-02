import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { Cron } from '@nestjs/schedule';
import { Report, ReportExpense, ReportPaymentRelation, ReportQuery } from '@tk-postral/postral-entities';
import { AdminSettingsService } from './admin-settings.service';
import { AdminSettingsDto, PLATFORM_COMISSION_TOTAL } from '@tk-postral/payment-common';
import { AmountCalculationUtil } from '@tk-postral/common-utils';
import { PaymentService } from './payment.service';
import { runInTransaction, TransactionalService } from './base/transactional-service';

type BillingConfig = {
    label: string;
    reportType: 'SELLER' | 'PLATFORM_SELLER';
    /** platformCommission yalnızca includePlatformCommission true ise doludur, aksi halde 0. */
    amountOf: (report: Report, platformCommission: number) => number;
    /** Raporun PLATFORM_COMISSION_TOTAL expense'i yüklenip amountOf'a verilir. */
    includePlatformCommission?: boolean;
    customerAccountId: string;
    sellerAccountId: string;
    itemId: string;
    itemName: (periodDesc: string) => string;
    taxRate: number;
};

@Injectable()
export class BillingService extends TransactionalService {
    private readonly logger = new Logger(BillingService.name);
    /** Faturalanmadan bekletilen son gün sayısı (bugün dahil). Bkz. billingCutoffLabel. */
    private static readonly BILLING_HOLD_BACK_DAYS = 2;

    constructor(
        @InjectRepository(Report)
        private readonly reportRepo: Repository<Report>,
        @InjectRepository(ReportQuery)
        private readonly queryRepo: Repository<ReportQuery>,
        @InjectRepository(ReportPaymentRelation)
        private readonly relationRepo: Repository<ReportPaymentRelation>,
        @InjectRepository(ReportExpense)
        private readonly expenseRepo: Repository<ReportExpense>,
        private readonly adminSettingsService: AdminSettingsService,
        private readonly paymentService: PaymentService
    ) {
        super();
    }

    // ─────────────────────────────────────────────────────────────
    // Cron: her gün 00:05'te çalışır, bugün fatura günüyse işleme başlar
    // ─────────────────────────────────────────────────────────────
    @Cron('0 5 0 * * *')
    async dailyBillingCheck() {
        const settings = await this.adminSettingsService.getAdminSettings();
        if (!settings.billingDays?.length || !settings.billingAccountId) {
            return;
        }
        const todayDayOfMonth = new Date().getDate();
        if (!settings.billingDays.includes(todayDayOfMonth)) {
            return;
        }
        this.logger.log(`Billing day detected (day ${todayDayOfMonth}). Starting billing run...`);
        await this.runBilling(settings);
    }

    // ─────────────────────────────────────────────────────────────
    // runBilling — admin panelinden veya cron'dan tetiklenebilir
    // ─────────────────────────────────────────────────────────────
    async runBilling(settings?: AdminSettingsDto, onMissingConfig: "THROW" | "SKIP" = "SKIP") {
        const resolvedSettings = settings ?? await this.adminSettingsService.getAdminSettings();
        if (!resolvedSettings.billingAccountId) {
            if (onMissingConfig === "THROW") {
                throw new Error('runBilling: billingAccountId is not configured. Cannot proceed.');
            }
            this.logger.warn('runBilling: billingAccountId is not configured. Skipping.');
            return;
        }

        // DAILY sorguları olan tüm satıcıları bul (SELLER veya PLATFORM_SELLER sorgusu olan)
        const sellerRows = await this.queryRepo
            .createQueryBuilder('rq')
            .select('DISTINCT rq.ownerAccountId', 'ownerAccountId')
            .where("rq.dateGrouping = 'DAILY'")
            .andWhere("rq.reportType IN ('SELLER', 'PLATFORM_SELLER')")
            .andWhere('rq.ownerAccountId IS NOT NULL')
            .getRawMany<{ ownerAccountId: string }>();

        if (sellerRows.length === 0) {
            this.logger.log('runBilling: No sellers found with DAILY queries.');
            return;
        }

        // Bir satıcıdaki hata (ör. eksik varsayılan adres) diğer satıcıların ve diğer fatura türünün
        // oluşmasını engellememeli; hatalar toplanıp sonda raporlanır.
        const failures: string[] = [];
        const attempt = async (label: string, ownerAccountId: string, currency: string, fn: () => Promise<void>) => {
            try {
                await fn();
            } catch (err) {
                const message = err instanceof Error ? err.message : String(err);
                failures.push(`${label} ${ownerAccountId} (${currency}): ${message}`);
                this.logger.error(
                    `${label} billing failed for seller ${ownerAccountId} (${currency}): ${err instanceof Error ? err.stack : message}`,
                );
            }
        };

        for (const { ownerAccountId } of sellerRows) {
            if (ownerAccountId === resolvedSettings.billingAccountId) continue;
            let currencies: string[];
            try {
                currencies = await this.getDistinctUnbilledCurrencies(ownerAccountId);
            } catch (err) {
                failures.push(`currencies ${ownerAccountId}: ${err instanceof Error ? err.message : String(err)}`);
                this.logger.error(`runBilling: could not list currencies for seller ${ownerAccountId}`, err as Error);
                continue;
            }
            for (const currency of currencies) {
                await attempt('Commission', ownerAccountId, currency,
                    () => this.createCommissionBillingForSeller(ownerAccountId, currency, resolvedSettings));
                await attempt('Earnings', ownerAccountId, currency,
                    () => this.createEarningsBillingForSeller(ownerAccountId, currency, resolvedSettings));
            }
        }

        this.logger.log(`runBilling: Completed for ${sellerRows.length} seller(s), ${failures.length} failure(s).`);
        // Manuel (admin panelinden) tetiklemede hatalar sessizce kaybolmasın.
        if (failures.length > 0 && onMissingConfig === "THROW") {
            throw new Error(`runBilling finished with ${failures.length} failure(s): ${failures.join(' | ')}`);
        }
    }

    // ─────────────────────────────────────────────────────────────
    // Komisyon faturası: Satıcı → Platform'a öder
    // Günlük PLATFORM_SELLER raporlarındaki netSaleAmount toplanır.
    // Vergi'yi yine platform ödeyeceği için netRevenue kullanılmaz.
    // Vergi oranı admin settings'ten alınır, faturaya tek bir item olarak eklenir.
    // ─────────────────────────────────────────────────────────────
    private createCommissionBillingForSeller(sellerAccountId: string, currency: string, settings: AdminSettingsDto) {
        return this.createBillingForSeller(sellerAccountId, currency, {
            label: 'Commission',
            reportType: 'PLATFORM_SELLER',
            amountOf: (r) => r.netSaleAmount || 0,
            // Komisyonu satıcı öder: satıcı müşteri, platform satıcı konumunda
            customerAccountId: sellerAccountId,
            sellerAccountId: settings.billingAccountId!,
            itemId: 'BILLING_COMMISSION',
            itemName: (period) => `Komisyon Faturası: ${period}`,
            taxRate: settings.comissionItemTax?.variations?.[0]?.taxRate ?? 0,
        });
    }

    // ─────────────────────────────────────────────────────────────
    // Hakediş faturası: Platform → Satıcıya öder
    // Günlük SELLER raporlarındaki netRevenueWithoutExpenseTaxed toplanır ve platform komisyonu
    // (PLATFORM_COMISSION_TOTAL) geri eklenir: komisyon satıcıya ayrı bir komisyon faturasıyla
    // kesildiği için hakedişten de düşülürse iki kez alınmış olur.
    // Ödeme kanalı ücretleri ve external platform komisyonları (ör. Trendyol) düşülmeye devam eder;
    // bunlar komisyon faturasının kapsamında değildir.
    // ─────────────────────────────────────────────────────────────
    private createEarningsBillingForSeller(sellerAccountId: string, currency: string, settings: AdminSettingsDto) {
        return this.createBillingForSeller(sellerAccountId, currency, {
            label: 'Earnings',
            reportType: 'SELLER',
            amountOf: (r, platformCommission) =>
                AmountCalculationUtil.addNumberValues(r.netRevenueWithoutExpenseTaxed || 0, platformCommission),
            includePlatformCommission: true,
            // Hakediş: platform ödüyor, satıcı alıyor
            customerAccountId: settings.billingAccountId!,
            sellerAccountId: sellerAccountId,
            itemId: 'BILLING_EARNINGS',
            itemName: (period) => `Hakediş: ${period}`,
            taxRate: 0,
        });
    }

    /**
     * Satıcının faturalanmamış günlük raporlarını toplayıp tek item'lı bir faturalama ödemesi oluşturur
     * ve raporları faturalandı olarak işaretler.
     *
     * Raporların seçilmesi, fatura ödemesinin oluşturulması ve raporların işaretlenmesi tek transaction'da:
     * herhangi bir adım patlarsa fatura da geri alınır ve raporlar bir sonraki turda tekrar denenir.
     * Raporlar FOR UPDATE ile kilitlendiği için eşzamanlı bir billing turu aynı raporları faturalayamaz.
     */
    private createBillingForSeller(ownerAccountId: string, currency: string, cfg: BillingConfig): Promise<void> {
        return runInTransaction(this.reportRepo.manager, manager =>
            this.transaction(manager).billUnbilledReports(ownerAccountId, currency, cfg));
    }

    /** Yalnızca transaction'a bağlı klon üzerinden çağrılır (bkz. createBillingForSeller). */
    private async billUnbilledReports(ownerAccountId: string, currency: string, cfg: BillingConfig): Promise<void> {
        const reports = await this.findBillableReports(cfg.label, cfg.reportType, ownerAccountId, currency);
        if (reports.length === 0) return;

        const commissionByReport = cfg.includePlatformCommission
            ? await this.findPlatformCommissionByReport(reports, ownerAccountId)
            : new Map<string, number>();
        const total = reports.reduce(
            (sum, r) => AmountCalculationUtil.addNumberValues(sum, cfg.amountOf(r, commissionByReport.get(r.id) ?? 0)),
            0,
        );
        if (total <= 0) {
            this.logger.log(`${cfg.label} billing skipped for seller ${ownerAccountId} (${currency}): total is ${total}`);
            return;
        }

        const payment = await this.paymentService.createBillingPayment({
            customerAccountId: cfg.customerAccountId,
            sellerAccountId: cfg.sellerAccountId,
            totalAmount: total,
            currency,
            itemId: cfg.itemId,
            itemName: cfg.itemName(this.buildPeriodDesc(reports)),
            taxRate: cfg.taxRate,
        });

        await this.markReportsAsBilled(reports);
        this.logger.log(
            `${cfg.label} billing payment created: ${payment.id} for seller ${ownerAccountId} (${currency}), amount: ${total}, covering ${reports.length} reports`,
        );
    }

    // ─────────────────────────────────────────────────────────────
    // Helpers
    // ─────────────────────────────────────────────────────────────

    /**
     * Faturalanmamış günlük raporları kilitleyerek getirir; digestion'ı tamamlanmamış
     * (WAITING / DIGESTING) ya da hatalı (FAILED) ilişkisi olan raporları dışarıda bırakır.
     * Aksi halde yarım rapor faturalanır ve sonradan işlenen tutarlar hiç faturalanmaz.
     */
    private async findBillableReports(
        label: string,
        reportType: 'SELLER' | 'PLATFORM_SELLER',
        ownerAccountId: string,
        currency: string,
    ): Promise<Report[]> {
        const reports = await this.findUnbilledReports(reportType, ownerAccountId, currency);
        if (reports.length === 0) return reports;

        const blockedRows = await this.relationRepo
            .createQueryBuilder('rel')
            .select('rel.reportId', 'reportId')
            .addSelect('rel.digestionStatus', 'digestionStatus')
            .where('rel.reportId IN (:...reportIds)', { reportIds: reports.map(r => r.id) })
            .andWhere("rel.digestionStatus IN ('WAITING', 'DIGESTING', 'FAILED')")
            .groupBy('rel.reportId')
            .addGroupBy('rel.digestionStatus')
            .getRawMany<{ reportId: string; digestionStatus: string }>();
        if (blockedRows.length === 0) return reports;

        const blocked = new Set(blockedRows.map(row => row.reportId));
        const blockedDesc = reports
            .filter(r => blocked.has(r.id))
            .map(r => `${r.periodLabel}[${blockedRows.filter(row => row.reportId === r.id).map(row => row.digestionStatus).join(',')}]`)
            .join(', ');
        this.logger.warn(
            `${label} billing for seller ${ownerAccountId} (${currency}) skips ${blocked.size} report(s) with unfinished or failed digestion: ${blockedDesc}`,
        );
        return reports.filter(r => !blocked.has(r.id));
    }

    private async findUnbilledReports(
        reportType: 'SELLER' | 'PLATFORM_SELLER',
        ownerAccountId: string,
        currency: string,
    ): Promise<Report[]> {
        // Son BILLING_HOLD_BACK_DAYS gün (bugün dahil) faturalanmaz; bkz. billingCutoffLabel.
        const cutoffLabel = this.billingCutoffLabel();
        return await this.reportRepo
            .createQueryBuilder('r')
            .setLock('pessimistic_write')
            .innerJoin('r.query', 'rq')
            .where('rq.ownerAccountId = :ownerAccountId', { ownerAccountId })
            .andWhere("rq.dateGrouping = 'DAILY'")
            .andWhere('rq.reportType = :reportType', { reportType })
            .andWhere('r.currency = :currency', { currency })
            .andWhere('r.billedAt IS NULL')
            .andWhere('r.archived = false')
            .andWhere('r.paymentCount > 0')
            .andWhere('r.periodLabel < :cutoffLabel', { cutoffLabel })
            .getMany();
    }

    /** Raporların satıcı hesabına yazılmış platform komisyonu toplamları (reportId → tutar). */
    private async findPlatformCommissionByReport(reports: Report[], ownerAccountId: string): Promise<Map<string, number>> {
        const expenses = await this.expenseRepo.find({
            where: {
                reportId: In(reports.map(r => r.id)),
                accountId: ownerAccountId,
                expenseKey: PLATFORM_COMISSION_TOTAL,
            },
        });
        const byReport = new Map<string, number>();
        for (const expense of expenses) {
            byReport.set(expense.reportId,
                AmountCalculationUtil.addNumberValues(byReport.get(expense.reportId) ?? 0, expense.expenseAmount || 0));
        }
        return byReport;
    }

    private async getDistinctUnbilledCurrencies(ownerAccountId: string): Promise<string[]> {
        const cutoffLabel = this.billingCutoffLabel();
        const rows = await this.reportRepo
            .createQueryBuilder('r')
            .select('DISTINCT r.currency', 'currency')
            .innerJoin('r.query', 'rq')
            .where('rq.ownerAccountId = :ownerAccountId', { ownerAccountId })
            .andWhere("rq.dateGrouping = 'DAILY'")
            .andWhere("rq.reportType IN ('SELLER', 'PLATFORM_SELLER')")
            .andWhere('r.billedAt IS NULL')
            .andWhere('r.archived = false')
            .andWhere('r.paymentCount > 0')
            .andWhere('r.periodLabel < :cutoffLabel', { cutoffLabel })
            .getRawMany<{ currency: string }>();
        return rows.map(r => r.currency);
    }

    /** DAILY periodLabel formatı: "YYYY-MM-DD" */
    /**
     * Bu etiketten küçük (daha eski) DAILY raporlar faturalanabilir.
     *
     * Rapor günü ödemenin createdAt'ine göre belirlenir; gece yarısına yakın oluşturulup sonradan
     * tamamlanan bir ödeme önceki günün raporuna eklenir. Rapor o arada faturalanmışsa bu tutar
     * hiç faturalanmaz. Bu yüzden son BILLING_HOLD_BACK_DAYS gün (bugün dahil) bekletilir ve bir
     * sonraki fatura gününe kalır; hiçbir gün atlanmaz, yalnızca kayar.
     * Örn. 2 gün: 10'unda çalışan billing 8'i dahil öncesini faturalar, 9 ve 10 sonraki tura kalır.
     */
    private billingCutoffLabel(now = new Date()): string {
        const cutoff = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (BillingService.BILLING_HOLD_BACK_DAYS - 1));
        const y = cutoff.getFullYear();
        const m = String(cutoff.getMonth() + 1).padStart(2, '0');
        const d = String(cutoff.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
    }

    private async markReportsAsBilled(reports: Report[]): Promise<void> {
        if (reports.length === 0) return;
        await this.reportRepo.update(
            { id: In(reports.map(r => r.id)) },
            { billedAt: new Date() },
        );
    }

    private buildPeriodDesc(reports: Report[]): string {
        const labels = reports.map(r => r.periodLabel).sort();
        if (labels.length === 0) return '';
        if (labels.length === 1) return labels[0];
        return `${labels[0]} - ${labels[labels.length - 1]}`;
    }
}
