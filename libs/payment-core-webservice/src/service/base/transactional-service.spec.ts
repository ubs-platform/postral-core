import { DataSource, EntityManager, Repository } from 'typeorm';
import { runInTransaction, TransactionalService } from './transactional-service';

class Entity { }

// withRepository/instanceof için gerçek EntityManager ve Repository nesneleri; bağlantı sahte.
const fakeConnection = {} as DataSource;
const newManager = () => new EntityManager(fakeConnection);

/** `transaction(cb)` çağrısını gerçek DB olmadan taklit eden kaynak; callback'e sabit tx manager'ı verir. */
function fakeSource(txManager: EntityManager) {
    const log: string[] = [];
    const source = {
        async transaction(cb: (m: EntityManager) => Promise<unknown>) {
            log.push('begin');
            try {
                const result = await cb(txManager);
                log.push('commit');
                return result;
            } catch (err) {
                log.push('rollback');
                throw err;
            }
        },
    };
    return { source: source as unknown as EntityManager, log };
}

class ChildService extends TransactionalService {
    parent?: ParentService;
    constructor(readonly childRepo: Repository<Entity>) { super(); }
    emit(log: string[], name: string) { this.afterCommit(() => log.push(name)); }
}

class ParentService extends TransactionalService {
    counter = 0;
    readonly shared = new Map<string, number>();
    constructor(
        readonly repo: Repository<Entity>,
        readonly child: ChildService,
        readonly plain: { repo: Repository<Entity> },
        readonly em: EntityManager,
    ) { super(); }
    manager() { return this.txManager; }
    emit(log: string[], name: string) { this.afterCommit(() => log.push(name)); }
}

function build() {
    const base = newManager();
    const child = new ChildService(new Repository(Entity, base));
    const plain = { repo: new Repository(Entity, base) };
    const parent = new ParentService(new Repository(Entity, base), child, plain, base);
    child.parent = parent;
    return { base, child, plain, parent };
}

describe('TransactionalService', () => {
    it('binds repositories, entity managers and transactional dependencies to the manager', () => {
        const { base, child, plain, parent } = build();
        const tx = newManager();

        const bound = parent.transaction(tx);

        expect(bound).not.toBe(parent);
        expect(bound.repo.manager).toBe(tx);
        expect(bound.repo.target).toBe(Entity);
        expect(bound.em).toBe(tx);
        expect(bound.manager()).toBe(tx);
        expect(bound.child).not.toBe(child);
        expect(bound.child.childRepo.manager).toBe(tx);
        // Döngüsel bağımlılık aynı bağlı klona çözülür.
        expect(bound.child.parent).toBe(bound);
        // TransactionalService olmayan nesnelere dokunulmaz.
        expect(bound.plain).toBe(plain);
        // Asıl servis değişmez.
        expect(parent.repo.manager).toBe(base);
        expect(parent.manager()).toBeUndefined();
        // Mutable state paylaşılır, prototip üzerinden metotlar çalışır.
        bound.shared.set('a', 1);
        expect(parent.shared.get('a')).toBe(1);
    });

    it('memoizes clones per manager and rebinds clones from their origin', () => {
        const { parent } = build();
        const tx1 = newManager();
        const tx2 = newManager();

        expect(parent.transaction(tx1)).toBe(parent.transaction(tx1));
        expect(parent.transaction(tx1).child).toBe(parent.child.transaction(tx1));
        const rebound = parent.transaction(tx1).transaction(tx2);
        expect(rebound).toBe(parent.transaction(tx2));
        expect(Object.getPrototypeOf(rebound)).toBe(parent);
    });

    it('redirects DataSource fields to the transaction manager', () => {
        const tx = newManager();
        const dataSource = Object.create(DataSource.prototype) as DataSource;
        Object.defineProperty(dataSource, 'manager', { value: newManager() });
        (dataSource as unknown as { options: unknown }).options = { type: 'mariadb' };
        class UsesDataSource extends TransactionalService {
            constructor(readonly ds: DataSource) { super(); }
        }

        const bound = new UsesDataSource(dataSource).transaction(tx);

        expect(bound.ds).toBeInstanceOf(DataSource);
        expect(bound.ds.manager).toBe(tx);
        expect(bound.ds.options).toEqual({ type: 'mariadb' });
    });

    it('runs afterCommit callbacks only after commit, in order', async () => {
        const { parent } = build();
        const tx = newManager();
        const { source, log } = fakeSource(tx);

        const result = await runInTransaction(source, async m => {
            parent.transaction(m).emit(log, 'parent-event');
            parent.transaction(m).child.emit(log, 'child-event');
            log.push('work');
            return 42;
        });

        expect(result).toBe(42);
        expect(log).toEqual(['begin', 'work', 'commit', 'parent-event', 'child-event']);
    });

    it('drops afterCommit callbacks on rollback', async () => {
        const { parent } = build();
        const tx = newManager();
        const { source, log } = fakeSource(tx);

        await expect(runInTransaction(source, async m => {
            parent.transaction(m).emit(log, 'event');
            throw new Error('boom');
        })).rejects.toThrow('boom');

        expect(log).toEqual(['begin', 'rollback']);
    });

    it('merges a nested scope into the outer one only when the nested work succeeds', async () => {
        const { parent } = build();
        const tx = newManager();
        const { source, log } = fakeSource(tx);

        await runInTransaction(source, async m => {
            parent.transaction(m).emit(log, 'outer');
            await runInTransaction(source, async inner => {
                parent.transaction(inner).emit(log, 'nested-ok');
            });
            await runInTransaction(source, async inner => {
                parent.transaction(inner).emit(log, 'nested-failed');
                throw new Error('nested');
            }).catch(() => log.push('nested-caught'));
            log.push('outer-work');
        });

        expect(log).toEqual([
            'begin', 'begin', 'commit', 'begin', 'rollback', 'nested-caught', 'outer-work', 'commit',
            'outer', 'nested-ok',
        ]);
    });

    it('runs afterCommit immediately outside a transaction and keeps going when a callback throws', async () => {
        const { parent } = build();
        const log: string[] = [];
        parent.emit(log, 'immediate');
        expect(log).toEqual(['immediate']);

        const tx = newManager();
        const { source } = fakeSource(tx);
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        await runInTransaction(source, async m => {
            const bound = parent.transaction(m) as unknown as { afterCommit(fn: () => unknown): void };
            bound.afterCommit(() => { throw new Error('side effect failed'); });
            bound.afterCommit(() => log.push('after-failure'));
        });
        expect(log).toEqual(['immediate', 'after-failure']);
        expect(errorSpy).toHaveBeenCalled();
        errorSpy.mockRestore();
    });

    it('refuses afterCommit on a manager that was not opened with runInTransaction', () => {
        const { parent } = build();
        expect(() => parent.transaction(newManager()).emit([], 'x')).toThrow(/runInTransaction/);
    });
});
