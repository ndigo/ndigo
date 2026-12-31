/**
 * Task scheduler contracts.
 */
import { like } from '@ndigo/util/types';
import { type LockDriver } from '@ndigo/locks';
import type { Schedule } from './schedule';
import type { TaskScheduler } from './task-scheduler';

/**
 * Task scheduler contracts.
 *
 * @example
 * ```ts
 * const task: ScheduledTaskDefinition = { name: 'nightly', schedule: new CronSchedule('0 0 * * *'), run: async () => {} };
 * ```
 */
export interface ScheduledTaskDefinition {
    /**
     * Unique task name (used in diagnostics and stats).
     */
    readonly name: string;
    /**
     * The schedule deciding when the task fires.
     */
    readonly schedule: Schedule;
    /**
     * Optional cap: when a run exceeds this duration the single-flight slot
     * is released and a warning is emitted. The task itself is not
     * cancelled — Node has no preemptive cancellation.
     */
    readonly maxRunTimeMs?: number;
    /**
     * Distributed lock key: the scheduler acquires the named lock
     * before each run and releases it after (finally-style), so only one
     * node executes this task at a time. When {@link oncePerFire} is set, the
     * actual key is `<lockKey>:fire:<fireInstantMs>` and it is retained until
     * the lease TTL expires.
     */
    readonly lockKey?: string;
    /**
     * Retain the lock per fire (`<lockKey>:fire:<fireInstantMs>`, never
     * released after the run) so the same wall-clock fire runs on at most one
     * node — the sibling whose timer fires later sees the retained lease and
     * skips. Requires `lockKey`.
     */
    readonly oncePerFire?: boolean;
    /**
     * How long to wait for a contended lock before skipping the fire
     * (ms; `0`/absent = skip immediately on contention).
     */
    readonly lockWaitMs?: number;
    /**
     * Poll interval while waiting for a contended lock (ms).
     */
    readonly lockWaitStepMs?: number;
    /**
     * Lock lease duration (ms). Must cover the whole run — a lease that
     * lapses mid-run lets another node take over (at-least-once posture).
     */
    readonly lockTTLMs?: number;
    /**
     * Executes the task once.
     *
     * @param at - The tick instant: the `now` passed to `TaskScheduler.tick`,
     *   or the due time the wall-clock timer fired for.
     */
    run(at: Date): void | Promise<void>;
}

/**
 * Why a scheduled fire did not run.
 *
 * - `lock-held` — the task's distributed lock stayed held past the wait budget;
 * - `in-flight` — the previous run was still in flight (single-flight skip).
 *
 * @example
 * const reason: TaskSkipReason = 'lock-held';
 */
export type TaskSkipReason = 'lock-held' | 'in-flight';

/**
 * A skipped fire, reported to `TaskSchedulerInit.onSkip` (and counted in
 * {@link TaskStats.skips}).
 *
 * @example
 * ```ts
 * const event: TaskSkipEvent = {
 *     name: 'maintenance.archive',
 *     reason: 'lock-held',
 *     lockKey: 'maintenance',
 *     at: new Date(),
 * };
 * ```
 */
export interface TaskSkipEvent {
    /** The task name. */
    readonly name: string;
    /** Why the fire was skipped. */
    readonly reason: TaskSkipReason;
    /** The lock key, when the reason is `lock-held`. */
    readonly lockKey?: string;
    /** When the skip was observed (the scheduler's clock). */
    readonly at: Date;
}

/**
 * Options for constructing a {@link TaskScheduler}.
 *
 * @example
 * ```ts
 * const options: TaskSchedulerInit = { clock: () => new Date() };
 * ```
 */
export interface TaskSchedulerInit {
    /**
     * Injectable clock; defaults to the system clock. Used for all
     * bookkeeping (next-fire anchors, completion times).
     */
    clock?: () => Date;
    /**
     * Warning sink (e.g. `maxRunTime` violations); defaults to the
     * `ndigo-scheduler:task-scheduler` `@ndigo/log` warning channel.
     */
    warn?: (message: string) => void;
    /**
     * The distributed lock driver for `@scheduled({ lock })` tasks
     *. `undefined` (default) resolves the `lockDriver` entry from
     * the injected application context; pass `null` to leave locked tasks
     * failing loudly when no entry exists.
     */
    lockDriver?: LockDriver | null;
    /**
     * Observes skipped fires: a locked task whose lock stayed held past its
     * wait budget (`lock-held`), or a fire skipped because the previous run was
     * still in flight (`in-flight`). Supplying a handler replaces the default
     * `lock-held` warning log; every skip is also counted in
     * `getStats(name).skips`.
     */
    onSkip?: (event: TaskSkipEvent) => void;
}

/**
 * Observable statistics for a registered task.
 *
 * @example
 * ```ts
 * const stats: TaskStats = scheduler.getStats('nightly');
 * ```
 */
export interface TaskStats {
    /**
     * Runs started.
     */
    readonly runs: number;
    /**
     * Runs that threw (exceptions are isolated per run).
     */
    readonly failures: number;
    /**
     * Fires skipped: lock held past the wait budget, or previous run still in flight.
     */
    readonly skips: number;
    /**
     * Whether the previous run is still in flight (single-flight — the next
     * tick skips while this is set).
     */
    readonly inFlight: boolean;
    /**
     * When the most recent run started, if any.
     */
    readonly lastStartedAt: Date | null;
    /**
     * The most recent run error, if any.
     */
    readonly lastError: Error | null;
}

/**
 * Runtime state of a registered task: next-fire bookkeeping, single-flight
 * flag, and run statistics.
 *
 * @example
 * ```ts
 * const state: TaskState = { definition: task, inFlight: false, nextRunAt: null, runs: 0, failures: 0, skips: 0, lastError: null, lastStartedAt: null, lastCompletedAt: null };
 * ```
 */
export interface TaskState {
    /** The task definition. */
    readonly definition: ScheduledTaskDefinition;
    /** Whether a run is currently in flight. */
    inFlight: boolean;
    /** The next scheduled run time, or null when none. */
    nextRunAt: Date | null;
    /** The number of runs completed. */
    runs: number;
    /** The number of failed runs. */
    failures: number;
    /** Fires skipped: lock held past the wait budget, or previous run still in flight. */
    skips: number;
    /** The last error, or null when none. */
    lastError: Error | null;
    /** When the last run started, or null. */
    lastStartedAt: Date | null;
    /** When the last run completed, or null. */
    lastCompletedAt: Date | null;
}

/**
 * Largest delay `setTimeout` accepts — beyond this Node fires the timer
 * after ~1ms instead, which would turn far-future schedules into a busy
 * re-arm loop. The engine caps at this and lets the early wake re-arm.
 */

export const likeTaskScheduler = like({
    register: Function,
    tick: Function,
    start: Function,
    stop: Function,
}) as (value: unknown) => value is TaskScheduler;

/**
 * The task-execution engine: next-fire tracking, single-flight runs, error
 * isolation, `maxRunTime` races, and drain on destroy.
 *
 * The engine is driven two ways:
 * - `tick(now)` — deterministic, testable, and suited to an application
 *   loop: fires every due task and awaits the runs it started.
 * - `start()`/`stop()` — a wall-clock timer chain that calls `tick` at each
 *   computed next-fire time (fire-and-forget; single-flight guards overlap).
 */
