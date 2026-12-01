import { DataSource, EntityManager, Repository } from 'typeorm';

/**
 * Servisleri bir transaction'a bağlamak için altyapı.
 *
 * Kullanım:
 *
 *   await runInTransaction(this.dataSource, async manager => {
 *       const payment = await this.paymentService.transaction(manager).createBillingPayment(...);
 *       ...
 *   });
 *
 * `service.transaction(manager)` servisin bağlı bir klonunu döner. Klonda:
 *  - `Repository` alanları `manager.withRepository(...)` ile transaction'a bağlanır,
 *  - `EntityManager` alanları transaction manager'ı olur,
 *  - `DataSource` alanları transaction manager'ına yönlenen bir görünümle değiştirilir,
 *  - `TransactionalService` olan bağlılıklar da aynı manager'a bağlanır (zincir boyunca yayılır).
 * Klonlar manager başına bir kez üretilir; döngüsel bağımlılıklar (forwardRef) sorun çıkarmaz.
 *
 * DİKKAT:
 *  - Klon `Object.create(asıl)` ile üretilir. Map/Subject gibi nesneler asıl servisle paylaşılır,
 *    ama klon üzerinden yapılan primitive atamalar (`this.flag = true`) yalnızca klonda kalır.
 *    Flag/kilit niteliğindeki alanları bağlı klon üzerinden değiştirmeyin.
 *  - `TransactionalService` olmayan bağlılıklar transaction dışında çalışmaya devam eder.
 *  - Event, webhook, stream gibi dış yan etkiler `afterCommit(...)` ile kuyruğa alınmalıdır;
 *    aksi halde rollback olan bir işlem için dışarıya bildirim gitmiş olur.
 */
export abstract class TransactionalService {
    /** Servisin verilen transaction manager'ına bağlı klonunu döner. */
    transaction(manager: EntityManager): this {
        return bindToTransaction(this, manager);
    }

    /** Bağlı klonlarda transaction manager'ı, asıl serviste `undefined`. */
    protected get txManager(): EntityManager | undefined {
        return (this as unknown as Record<symbol, EntityManager | undefined>)[TX_MANAGER];
    }

    /**
     * Yan etkiyi transaction commit edildikten sonra çalıştırır; rollback'te atılır.
     * Transaction dışında (asıl serviste) hemen çalıştırılır.
     */
    protected afterCommit(fn: AfterCommitCallback): void {
        const manager = this.txManager;
        if (!manager) {
            runSafely(fn);
            return;
        }
        const scope = scopes.get(manager);
        if (!scope) {
            throw new Error(
                'afterCommit requires a transaction opened with runInTransaction(); ' +
                'the commit of this manager cannot be observed.',
            );
        }
        scope.queue.push(fn);
    }
}

export type AfterCommitCallback = () => unknown;

/**
 * Transaction açar, callback'e transaction manager'ını verir ve commit sonrasında
 * `afterCommit` kuyruğunu çalıştırır. İç içe çağrılarda (aynı manager) savepoint kullanılır;
 * iç kuyruk yalnızca iç işlem başarılı olursa dış kuyruğa aktarılır.
 */
export async function runInTransaction<T>(
    source: DataSource | EntityManager,
    work: (manager: EntityManager) => Promise<T>,
): Promise<T> {
    let scope: TransactionScope | undefined;
    const result = await source.transaction(async manager => {
        const parent = scopes.get(manager);
        scope = new TransactionScope(parent);
        scopes.set(manager, scope);
        try {
            return await work(manager);
        } finally {
            if (parent) scopes.set(manager, parent);
            else scopes.delete(manager);
        }
    });

    if (scope?.parent) {
        scope.parent.queue.push(...scope.queue);
    } else if (scope) {
        for (const fn of scope.queue) {
            await runSafely(fn);
        }
    }
    return result;
}

class TransactionScope {
    readonly queue: AfterCommitCallback[] = [];
    constructor(readonly parent?: TransactionScope) { }
}

const TX_MANAGER = Symbol('transactionalService.manager');
const TX_ORIGIN = Symbol('transactionalService.origin');
const scopes = new WeakMap<EntityManager, TransactionScope>();
const clonesByManager = new WeakMap<EntityManager, Map<object, object>>();

function bindToTransaction<T extends object>(service: T, manager: EntityManager): T {
    const origin = ((service as Record<symbol, unknown>)[TX_ORIGIN] ?? service) as T;
    let clones = clonesByManager.get(manager);
    if (!clones) {
        clones = new Map();
        clonesByManager.set(manager, clones);
    }
    const cached = clones.get(origin);
    if (cached) return cached as T;

    const clone = Object.create(origin) as Record<string | symbol, unknown>;
    Object.defineProperty(clone, TX_ORIGIN, { value: origin });
    Object.defineProperty(clone, TX_MANAGER, { value: manager });
    // Döngüsel bağımlılıklar için alanları bağlamadan önce önbelleğe al.
    clones.set(origin, clone);

    for (const [key, value] of Object.entries(origin)) {
        if (value instanceof Repository) {
            clone[key] = manager.withRepository(value);
        } else if (value instanceof TransactionalService) {
            clone[key] = bindToTransaction(value, manager);
        } else if (value instanceof EntityManager) {
            clone[key] = manager;
        } else if (value instanceof DataSource) {
            clone[key] = dataSourceView(value, manager);
        }
    }
    return clone as T;
}

/** DataSource kullanan kodun transaction içinde kalması için manager'a yönlenen görünüm. */
function dataSourceView(dataSource: DataSource, manager: EntityManager): DataSource {
    // Proxy yerine prototip zinciri: salt-okunur alanlarda Proxy invariant'larına takılmaz ve
    // DataSource'un kendi metotları da `this.manager` üzerinden transaction'a yönlenir.
    const view = Object.create(dataSource) as DataSource;
    const redirected: Record<string, unknown> = {
        manager,
        transaction: manager.transaction.bind(manager),
        getRepository: manager.getRepository.bind(manager),
        createQueryBuilder: manager.createQueryBuilder.bind(manager),
        query: manager.query.bind(manager),
    };
    for (const [key, value] of Object.entries(redirected)) {
        Object.defineProperty(view, key, { value, enumerable: true });
    }
    return view;
}

async function runSafely(fn: AfterCommitCallback): Promise<void> {
    try {
        await fn();
    } catch (err) {
        // Commit zaten gerçekleşti; yan etki hatası işlemi geri almamalı.
        console.error('afterCommit callback failed:', err);
    }
}
