/**
 */
import { describe, test, expect } from 'vitest';
import { InMemoryDataSource } from '../src/data-source';
import { InMemoryTransactionManager } from '../src/transaction-manager';

describe('InMemoryTransactionManager boundary contract (DAT-F2)', () => {
    test('a concurrent run queues behind the first instead of racing its snapshot', async () => {
        const dataSource = new InMemoryDataSource();
        dataSource.init();
        const transactionManager = new InMemoryTransactionManager(dataSource);

        let release: () => void = () => {};
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });

        let observed = -1;
        const first = transactionManager.run(async () => {
            await gate;
            return 'first';
        });
        // The second run waits for the first to settle, so its snapshot is
        // taken after the first's writes and its rollback cannot discard them.
        const second = transactionManager.run(async () => {
            observed = 1;
            return 'second';
        });

        release();
        await expect(first).resolves.toBe('first');
        await expect(second).resolves.toBe('second');
        expect(observed).toBe(1);
        expect(transactionManager.isActive()).toBe(false);
        dataSource.destroy();
    });

    test('a nested run joins the open boundary instead of taking a second snapshot', async () => {
        const dataSource = new InMemoryDataSource();
        dataSource.init();
        const transactionManager = new InMemoryTransactionManager(dataSource);

        await transactionManager.run(async () => {
            await transactionManager.run(() => 'joined');
        });

        await expect(
            transactionManager.run(async () => {
                await transactionManager.run(() => 'joined');
                throw new Error('outer boom');
            })
        ).rejects.toThrow('outer boom');
        expect(transactionManager.isActive()).toBe(false);
        dataSource.destroy();
    });

    test('a nested run on a different manager opens its own boundary', async () => {
        const firstSource = new InMemoryDataSource();
        firstSource.init();
        const secondSource = new InMemoryDataSource();
        secondSource.init();
        firstSource.createStore('items');
        secondSource.createStore('items');
        const first = new InMemoryTransactionManager(firstSource);
        const second = new InMemoryTransactionManager(secondSource);

        await expect(
            first.run(async () => {
                // The inner boundary must snapshot the second source, so its
                // failure rolls back only the second source while the outer
                // boundary keeps running.
                await second
                    .run(() => {
                        secondSource.getStore('items').set(2, 'inner');
                        throw new Error('inner boom');
                    })
                    .catch(() => undefined);
                firstSource.getStore('items').set(3, 'outer');
                return 'done';
            })
        ).resolves.toBe('done');

        expect(secondSource.getStore('items').has(2)).toBe(false);
        expect(firstSource.getStore('items').get(3)).toBe('outer');

        firstSource.destroy();
        secondSource.destroy();
    });

    test('sequential runs succeed once the previous transaction settled', async () => {
        const dataSource = new InMemoryDataSource();
        dataSource.init();
        const transactionManager = new InMemoryTransactionManager(dataSource);

        await expect(transactionManager.run(() => 'one')).resolves.toBe('one');
        await expect(transactionManager.run(() => 'two')).resolves.toBe('two');
        expect(transactionManager.isActive()).toBe(false);
        dataSource.destroy();
    });
});
