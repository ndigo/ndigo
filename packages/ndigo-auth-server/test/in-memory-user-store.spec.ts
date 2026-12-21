/**
 * In-memory user store seeding and lookup.
 */
// @vitest-environment node
import { describe, test, expect } from 'vitest';
import type { UserRecord } from '@ndigo/auth-core';
import { InMemoryUserStore } from '../src/in-memory-user-store';

const record: UserRecord = { id: 'usr_1', username: 'ada', passwordHash: null, roles: ['observer'] };

describe('InMemoryUserStore', () => {
    test('seeds through a private initializer, never an overridden upsert', async () => {
        class TrackingStore extends InMemoryUserStore {
            upsertCalls = 0;

            override upsert(value: UserRecord): this {
                this.upsertCalls += 1;
                return super.upsert(value);
            }
        }

        const store = new TrackingStore([record]);

        // The base constructor must not dispatch through the override: the
        // subclass's field initializers have not run yet at that point.
        expect(store.upsertCalls).toBe(0);
        await expect(store.findById('usr_1')).resolves.toBe(record);
    });

    test('upsert keeps both indexes in step', async () => {
        const store = new InMemoryUserStore();
        store.upsert(record);
        store.upsert({ ...record, roles: ['commander'] });

        expect((await store.findById('usr_1'))?.roles).toEqual(['commander']);
        expect((await store.findByUsername('ada'))?.roles).toEqual(['commander']);
    });

    test('incrementTokenVersion advances the stored record', async () => {
        const store = new InMemoryUserStore([record]);

        expect(await store.incrementTokenVersion('usr_1')).toBe(1);
        expect((await store.findById('usr_1'))?.tokenVersion).toBe(1);
    });
});
