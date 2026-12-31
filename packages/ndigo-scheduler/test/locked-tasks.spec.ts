/**
 * `@scheduled({ lock })` runner specs: the TaskScheduler acquires
 * the named distributed lock before each locked run, releases it in the
 * finally, skips contended fires (optionally after a bounded wait), and
 * fails loud when a locked task has no lock driver at all.
 */
import { describe, test, expect } from 'vitest';
import { FrameworkError } from '@ndigo/core';
import { InProcessLockDriver } from '@ndigo/locks';
import { TaskScheduler } from '../src/task-scheduler';
import { IntervalSchedule } from '../src/schedule';
import type { ScheduledTaskDefinition, TaskSkipEvent } from '../src/task-scheduler';

function schedule(fixedRateMs: number) {
    return new IntervalSchedule('fixedRate', fixedRateMs);
}

function walkingClock() {
    let now = new Date('2026-10-07T00:00:00.000Z');
    return {
        clock: () => now,
        advance: () => {
            now = new Date(now.getTime() + 1_000);
        },
    };
}

/**
 * A runnable counter task carrying a lock key.
 */
function lockedTask(name: string, lockKey: string, runs: string[], fail: boolean = false): ScheduledTaskDefinition {
    return {
        name,
        schedule: schedule(1_000),
        lockKey,
        run: () => {
            if (fail) {
                throw new Error(`${name} boom`);
            }
            runs.push(name);
        },
    };
}

describe('TaskScheduler locked tasks', () => {
    test('acquires the lock, runs, and releases it — consecutive fires both run', async () => {
        const time = walkingClock();
        const driver = new InProcessLockDriver();
        const runs: string[] = [];
        const scheduler = new TaskScheduler({ clock: time.clock, lockDriver: driver });

        scheduler.register({
            name: 'payroll',
            schedule: schedule(1_000),
            lockKey: 'payroll-window',
            run: () => {
                runs.push(time.clock().toISOString());
            },
        });

        time.advance(); // past the first fire
        expect(await scheduler.tick()).toBe(1);
        time.advance();
        expect(await scheduler.tick()).toBe(1);
        expect(runs).toHaveLength(2);
        await scheduler.destroy();
    });

    test('a contended lock skips the fire and keeps the task schedulable', async () => {
        const time = walkingClock();
        const driver = new InProcessLockDriver();
        const warnings: string[] = [];
        const scheduler = new TaskScheduler({ clock: time.clock, lockDriver: driver, warn: (m) => warnings.push(m) });
        scheduler.register(lockedTask('a', 'gate', []));

        const held = await driver.acquire('gate', { ttlMs: 60_000 });
        if (held === null) throw new Error('expected the external holder');

        time.advance(); // past the first fire
        expect(await scheduler.tick()).toBe(1); // the run STARTS (fire)…
        expect(scheduler.getStats('a')?.runs).toBe(1); // …but was skipped
        expect(scheduler.getStats('a')?.lastError).toBeNull();
        expect(warnings.some((message) => message.includes("lock 'gate' is held"))).toBe(true);

        // The finally normalized bookkeeping — a later fire runs normally.
        time.advance();
        await held.release();
        expect(await scheduler.tick()).toBe(1);
        await scheduler.destroy();
    });

    test('reports a contended pass to onSkip and counts it in stats', async () => {
        const time = walkingClock();
        const driver = new InProcessLockDriver();
        const warnings: string[] = [];
        const skipped: TaskSkipEvent[] = [];
        const scheduler = new TaskScheduler({
            clock: time.clock,
            lockDriver: driver,
            warn: (m) => warnings.push(m),
            onSkip: (event) => skipped.push(event),
        });
        scheduler.register(lockedTask('a', 'gate', []));

        const held = await driver.acquire('gate', { ttlMs: 60_000 });
        if (held === null) throw new Error('expected the external holder');

        time.advance();
        expect(await scheduler.tick()).toBe(1);

        expect(scheduler.getStats('a')).toMatchObject({ runs: 1, skips: 1, failures: 0 });
        expect(skipped).toHaveLength(1);
        expect(skipped[0]).toEqual({
            name: 'a',
            reason: 'lock-held',
            lockKey: 'gate',
            at: time.clock(),
        });
        // The handler replaces the default warning log.
        expect(warnings).toEqual([]);

        time.advance();
        await held.release();
        expect(await scheduler.tick()).toBe(1);
        expect(scheduler.getStats('a')).toMatchObject({ runs: 2, skips: 1 });
        await scheduler.destroy();
    });

    test('reports a single-flight skip as in-flight', async () => {
        const time = walkingClock();
        const skipped: TaskSkipEvent[] = [];
        const scheduler = new TaskScheduler({ clock: time.clock, onSkip: (event) => skipped.push(event) });
        let release: (() => void) | undefined;
        scheduler.register({
            name: 'slow',
            schedule: schedule(1_000),
            run: () =>
                new Promise<void>((resolve) => {
                    release = resolve;
                }),
        });

        time.advance();
        const first = scheduler.tick();
        time.advance();
        // The next tick sees the task in flight and skips it.
        const second = await scheduler.tick();
        expect(second).toBe(0);
        expect(skipped).toHaveLength(1);
        expect(skipped[0]).toMatchObject({ name: 'slow', reason: 'in-flight' });
        expect(scheduler.getStats('slow')?.skips).toBe(1);

        release?.();
        await first;
        await scheduler.destroy();
    });

    test('a bounded lockWait acquires as soon as the lock frees', async () => {
        const time = walkingClock();
        const driver = new InProcessLockDriver();
        const scheduler = new TaskScheduler({ clock: time.clock, lockDriver: driver, warn: () => {} });
        const runs: string[] = [];
        scheduler.register({
            name: 'patient',
            schedule: schedule(1_000),
            lockKey: 'wait-gate',
            lockWaitMs: 400,
            lockWaitStepMs: 25,
            run: () => {
                runs.push('ran');
            },
        });

        const held = await driver.acquire('wait-gate', { ttlMs: 60_000 });
        if (held === null) throw new Error('expected the external holder');

        const started = Date.now();
        // Release shortly after the tick starts waiting.
        const releaseSoon = (async () => {
            await new Promise<void>((resolve) => {
                setTimeout(resolve, 100);
            });
            await held.release();
        })();
        time.advance(); // past the first fire
        expect(await scheduler.tick()).toBe(1);
        await releaseSoon;

        expect(runs).toHaveLength(1);
        expect(Date.now() - started).toBeGreaterThan(50); // actually waited
        await scheduler.destroy();
    });

    test('a throwing run still releases the lease (finally)', async () => {
        const time = walkingClock();
        const driver = new InProcessLockDriver();
        const scheduler = new TaskScheduler({ clock: time.clock, lockDriver: driver, warn: () => {} });
        scheduler.register(lockedTask('boom', 'shared', [], true));

        time.advance(); // past the first fire
        expect(await scheduler.tick()).toBe(1);
        expect(scheduler.getStats('boom')?.failures).toBe(1);

        // The throwing run's finally released the lease: an immediate
        // external acquisition wins (no wait budget needed).
        const probe = await driver.acquire('shared', { ttlMs: 10_000 });
        if (probe === null) {
            throw new Error('the finally did not release the lease after the throw');
        }
        expect(await probe.release()).toBe(true);
        await scheduler.destroy();
    });

    test('oncePerFire retains a per-fire claim so the same wall-clock fire runs on one sibling only', async () => {
        const time = walkingClock();
        const driver = new InProcessLockDriver();
        const aRuns: Date[] = [];
        const bRuns: Date[] = [];
        const skipped: TaskSkipEvent[] = [];
        const a = new TaskScheduler({ clock: time.clock, lockDriver: driver });
        const b = new TaskScheduler({
            clock: time.clock,
            lockDriver: driver,
            onSkip: (event) => skipped.push(event),
        });
        const base = time.clock();
        const definition = (runs: Date[]): ScheduledTaskDefinition => ({
            name: 'maintenance',
            schedule: schedule(1_000),
            lockKey: 'maintenance',
            oncePerFire: true,
            run: (at: Date) => {
                runs.push(at);
            },
        });
        a.register(definition(aRuns));
        b.register(definition(bRuns));

        const fire1 = new Date(base.getTime() + 1_000);
        await a.tick(fire1);
        await b.tick(fire1);
        expect(aRuns.map((at) => at.getTime())).toEqual([fire1.getTime()]);
        expect(bRuns).toHaveLength(0);
        expect(skipped).toEqual([{ name: 'maintenance', reason: 'lock-held', lockKey: 'maintenance', at: base }]);
        // The retained claim is the derived per-fire key and is still held
        // after the run finished (it expires by lockTTL).
        expect(await driver.acquire(`maintenance:fire:${fire1.getTime()}`, { ttlMs: 1_000 })).toBeNull();

        // The next fire uses a new key and runs again — retention is per fire.
        const fire2 = new Date(base.getTime() + 2_000);
        await a.tick(fire2);
        await b.tick(fire2);
        expect(aRuns).toHaveLength(2);
        expect(bRuns).toHaveLength(0);
        expect(skipped).toHaveLength(2);
        await a.destroy();
        await b.destroy();
    });

    test('without oncePerFire a sibling runs the same fire after the first releases the lock', async () => {
        const time = walkingClock();
        const driver = new InProcessLockDriver();
        const aRuns: Date[] = [];
        const bRuns: Date[] = [];
        const a = new TaskScheduler({ clock: time.clock, lockDriver: driver });
        const b = new TaskScheduler({ clock: time.clock, lockDriver: driver });
        const base = time.clock();
        const definition = (runs: Date[]): ScheduledTaskDefinition => ({
            name: 'maintenance',
            schedule: schedule(1_000),
            lockKey: 'maintenance',
            run: (at: Date) => {
                runs.push(at);
            },
        });
        a.register(definition(aRuns));
        b.register(definition(bRuns));

        const fire1 = new Date(base.getTime() + 1_000);
        await a.tick(fire1);
        await b.tick(fire1);
        expect(aRuns).toHaveLength(1);
        expect(bRuns).toHaveLength(1);
        await a.destroy();
        await b.destroy();
    });

    test('a locked task with no lock driver fails loud instead of running unguarded', async () => {
        const time = walkingClock();
        const scheduler = new TaskScheduler({ clock: time.clock, warn: () => {} });
        const runs: string[] = [];
        scheduler.register(lockedTask('naive', 'gate', runs));

        time.advance(); // past the first fire
        expect(await scheduler.tick()).toBe(1);
        expect(runs).toHaveLength(0);
        expect(scheduler.getStats('naive')?.lastError).toBeInstanceOf(FrameworkError);
        await scheduler.destroy();
    });
});
