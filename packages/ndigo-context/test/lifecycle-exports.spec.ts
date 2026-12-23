/**
 * The lifecycle vocabulary is reachable from the context package an app
 * already depends on.
 */
import { describe, expect, it } from 'vitest';
import { likeDestroyable, likeManagedLifecycle, type Destroyable, type ManagedLifecycle } from '../src';

describe('lifecycle exports', () => {
    it('exposes the factory lifecycle vocabulary', () => {
        const entry: Destroyable = { destroy: () => {} };
        expect(likeDestroyable(entry)).toBe(true);
        expect(likeDestroyable({})).toBe(false);

        const managed: ManagedLifecycle = {
            phase: 0,
            isRunning: false,
            isAutoStartup: true,
            start: () => {},
            stop: () => {},
        };
        expect(likeManagedLifecycle(managed)).toBe(true);
    });
});
