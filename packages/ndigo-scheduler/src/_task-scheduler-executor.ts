/**
 * Task execution: single-flight tracking, lock release, failure recording,
 * and the maxRunTime race.
 */
import { toError } from '@ndigo/util';
import type { LockHandle } from '@ndigo/locks';
import type { TaskLockManager } from './_task-scheduler-lock.js';
import type { TaskSkipEvent, TaskState } from './task-scheduler-types.js';

/** The scheduler state execution reads. */
export interface TaskExecutorHost {
    /** The current time. */
    readonly clock: () => Date;
    /** The warning sink. */
    readonly warn: (message: string) => void;
    /** The skip sink (lock contention). */
    readonly onSkip: (event: TaskSkipEvent) => void;
    /** Lock acquisition/release. */
    readonly locks: TaskLockManager;
}

/** Runs tasks with single-flight tracking and failure isolation. */
export class TaskExecutor {
    readonly #host: TaskExecutorHost;
    readonly #active = new Set<Promise<void>>();

    /**
     * @param host - The scheduler state execution reads.
     */
    constructor(host: TaskExecutorHost) {
        this.#host = host;
    }

    /**
     * Executes one run with single-flight release, error isolation, and the
     * optional `maxRunTime` race.
     *
     * @param state - The task state to run.
     * @returns A promise resolving when the run (or its timeout race) settles.
     */
    async run(state: TaskState): Promise<void> {
        const promise = this.#execute(state);
        this.#active.add(promise);
        void promise.finally(() => {
            this.#active.delete(promise);
        });
        return promise;
    }

    /**
     * Waits for every in-flight run to settle.
     */
    async drain(): Promise<void> {
        if (this.#active.size > 0) {
            await Promise.allSettled(this.#active);
        }
    }

    async #execute(state: TaskState): Promise<void> {
        const { definition } = state;
        const fireAt = state.lastStartedAt ?? this.#host.clock();
        // A `oncePerFire` lock is retained until its TTL expires — never
        // released after the run — so a sibling whose timer fires later sees
        // the per-fire key still held and skips the same wall-clock fire.
        const retainLease = definition.lockKey !== undefined && definition.oncePerFire === true;
        let lease: LockHandle | null = null;
        let runPromise: Promise<void> | undefined;
        let timedOut = false;
        try {
            if (definition.lockKey !== undefined) {
                const acquisition = await this.#host.locks.acquire(definition, fireAt);
                lease = acquisition.lease;
                if (lease === null) {
                    // Contended (or the wait budget expired): this fire is
                    // skipped. The finally normalizes bookkeeping exactly
                    // like a completed run, so the task stays schedulable.
                    if (acquisition.skipped) {
                        state.skips += 1;
                        this.#host.onSkip({
                            name: definition.name,
                            reason: 'lock-held',
                            lockKey: definition.lockKey,
                            at: this.#host.clock(),
                        });
                    }
                    return;
                }
            }
            runPromise = Promise.resolve(definition.run(fireAt));
            if (definition.maxRunTimeMs === undefined) {
                await runPromise;
            } else {
                timedOut = await this.#raceMaxRunTime(state, runPromise, definition.maxRunTimeMs);
            }
        } catch (error) {
            this.#recordFailure(state, error);
        } finally {
            if (retainLease) {
                // Retained per-fire claim: the lease expires by TTL.
            } else if (timedOut && lease !== null && runPromise !== undefined) {
                // The capped run is still going: keep the lease with it and
                // release on settlement, so a successor fire cannot acquire
                // the lock and run concurrently with the timed-out task.
                void runPromise
                    .then(
                        () => undefined,
                        () => undefined
                    )
                    .then(() => this.#host.locks.release(lease))
                    .catch(() => undefined);
            } else {
                await this.#host.locks.release(lease);
            }
            state.inFlight = false;
            state.lastCompletedAt = this.#host.clock();
            const { schedule } = definition;
            if (schedule.intervalMs !== undefined && schedule.kind === 'fixedDelay') {
                // End-anchored: the next fire is one interval after completion.
                state.nextRunAt = new Date(state.lastCompletedAt.getTime() + schedule.intervalMs);
            }
        }
    }

    /**
     * Records a run failure on the task state.
     *
     * @param state - The task state to update.
     * @param error - The failure.
     */
    #recordFailure(state: TaskState, error: unknown): void {
        state.failures += 1;
        state.lastError = toError(error);
    }

    /**
     * Races a run against the `maxRunTime` cap.
     *
     * When the cap wins first, the single-flight slot is released and a
     * warning is emitted; a rejection arriving afterwards can no longer be
     * observed by the caller (the race has already settled), so it is
     * recorded here instead of being swallowed.
     *
     * The cap's timer is cleared as soon as the race settles, so a run that
     * finishes first never pins the event loop for the remainder of the cap.
     *
     * @param state - The task state.
     * @param runPromise - The running task.
     * @param maxRunTimeMs - The cap in milliseconds.
     * @returns Whether the cap won the race (the task is still running).
     */
    async #raceMaxRunTime(state: TaskState, runPromise: Promise<void>, maxRunTimeMs: number): Promise<boolean> {
        let timedOut = false;
        let capTimer: NodeJS.Timeout | undefined;
        const timer = new Promise<void>((resolve) => {
            capTimer = setTimeout(() => resolve(), maxRunTimeMs);
        });

        try {
            await Promise.race([
                runPromise.catch((error) => {
                    if (timedOut) {
                        this.#recordFailure(state, error);
                        return;
                    }
                    throw error;
                }),
                timer.then(() => {
                    timedOut = true;
                }),
            ]);
        } finally {
            // The race settled: an armed cap has no remaining purpose and
            // would keep the process alive until it fired (clearing an
            // already-fired timer is a no-op).
            clearTimeout(capTimer);
        }

        if (timedOut) {
            this.#host.warn(
                `TaskScheduler: task '${state.definition.name}' exceeded maxRunTime (${maxRunTimeMs}ms) — ` +
                    'released the single-flight slot; the task continues running in the background'
            );
        }
        return timedOut;
    }
}
