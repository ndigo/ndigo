/**
 * DrizzleDataSource owns its pooled libSQL client, so the container teardown
 * closes it.
 */
import { describe, expect, test } from 'vitest';
import { DrizzleDataSource } from '../src/drizzle-data-source';

describe('DrizzleDataSource teardown', () => {
    test('destroy closes the client and is idempotent', async () => {
        const source = new DrizzleDataSource();
        await source.init();
        await source.client.execute('create table t (id integer)');

        await source.destroy();

        expect(source.client.closed).toBe(true);
        await expect(source.client.execute('select 1')).rejects.toThrow();

        // A second teardown (graceful shutdown plus scope exit) is a no-op.
        await expect(source.destroy()).resolves.toBeUndefined();
    });
});
