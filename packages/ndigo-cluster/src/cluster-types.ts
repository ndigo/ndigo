/**
 * Public types for the cluster supervisor.
 */

/**
 * A spawned child as the runner sees it. The default spawner wraps
 * `node:child_process`; tests inject a scripted handle.
 *
 * @example
 * ```ts
 * child.signal('SIGTERM');
 * const exitCode = await child.waitForExit();
 * ```
 */
export interface ClusterChild {
    /** The operating-system process id. */
    readonly pid: number;
    /**
     * Sends a signal (e.g. `SIGTERM`) to the child — and, with the default
     * spawner on POSIX, to its whole process group so grandchildren
     * (`tsx`-spawned workers) are not orphaned.
     *
     * @param signal - The signal to send.
     */
    signal(signal: NodeJS.Signals): void;
    /** Force-kills the child (`SIGKILL`, process group with the default spawner). */
    kill(): void;
    /** Resolves with the child's exit code once the process terminates. */
    waitForExit(): Promise<number>;
}

/**
 * The spawn seam: a function producing a {@link ClusterChild} from a
 * command and environment. Injectable so restart/signal logic is
 * unit-testable without real processes.
 *
 * @example
 * ```ts
 * // env is the full merged environment (process.env + configured env + slot vars)
 * const child = spawner({ command: ['node', 'dist/main.js'], env });
 * ```
 */
export interface ClusterSpawner {
    (options: { command: string[]; cwd?: string; env: Record<string, string> }): ClusterChild;
}

/**
 * The signal-delivery seam: where the runner registers its OS-signal
 * handlers. Injectable so a test can trigger the relay without signaling
 * the vitest worker. Defaults to `process`.
 *
 * @example
 * ```ts
 * signalHost.on('SIGTERM', () => runner.abort());
 * signalHost.removeHandler('SIGTERM', handler);
 * ```
 */
export interface ClusterSignalHost {
    /**
     * Registers a handler for the signal.
     *
     * @param signal - The signal to listen for.
     * @param handler - The handler to invoke when the signal arrives.
     */
    on(signal: NodeJS.Signals, handler: () => void): void;
    /**
     * Removes a previously registered handler.
     *
     * @param signal - The signal the handler was registered for.
     * @param handler - The handler to remove.
     */
    removeHandler(signal: NodeJS.Signals, handler: () => void): void;
}

/**
 * Options for ClusterRunner.
 *
 * @example
 * ```ts
 * const options: ClusterRunnerInit = { size: 2, command: ['node', 'dist/main.js'] };
 * const runner = new ClusterRunner(options);
 * const result = await runner.run();
 * ```
 */
export interface ClusterRunnerInit {
    /** Number of worker slots (≥ 1). */
    size: number;
    /** The child command (argv), e.g. `['node', 'dist/main.js']`. */
    command: string[];
    /** Working directory for the children; defaults to the parent's cwd. */
    cwd?: string;
    /**
     * Base environment for every child, **merged over `process.env`** (for
     * custom spawners too — the runner passes the full merged record, not
     * only this override); slot variables (`NDIGO_CLUSTER_SLOT`,
     * `NDIGO_CLUSTER_SIZE`, `PORT`) are overlaid last.
     */
    env?: Record<string, string>;
    /**
     * Port base: when set, each child gets `PORT = base + slot` (the apps'
     * documented `PORT` env override) unless `ports` pins a value.
     */
    basePort?: number;
    /** Explicit per-slot `PORT` overrides (indexed by slot). */
    ports?: number[];
    /** Signals that trigger a graceful cluster stop (default `SIGINT`, `SIGTERM`). */
    signals?: NodeJS.Signals[];
    /**
     * How long a child may take to exit after the relayed signal before it
     * is force-killed. Default 12 000 ms — 2 s of slack over the Node
     * platform's 10 000 ms `gracefulShutdown` budget so the child's own
     * teardown deadline wins and a clean stop is not flipped by a
     * simultaneous SIGKILL. Keep this strictly greater than the child's
     * shutdown budget when you raise either.
     */
    shutdownTimeoutMs?: number;
    /** Respawn backoff base (default 500 ms). */
    restartBaseMs?: number;
    /** Respawn backoff ceiling (default 30 000 ms). */
    restartMaxMs?: number;
    /** Backoff jitter factor (default 0.2). */
    restartJitter?: number;
    /** Crash-loop guard: max respawns per slot per window. */
    maxRestartsPerWindow?: number;
    /** Crash-loop guard window (default 60 000 ms). */
    restartWindowMs?: number;
    /** Injectable epoch-ms clock. */
    clock?: () => number;
    /** Injectable spawner (defaults to `node:child_process`). */
    spawner?: ClusterSpawner;
    /** Injectable signal host (defaults to `process`). */
    signalHost?: ClusterSignalHost;
    /** Log sink; defaults to the `ndigo-cluster:runner` `@ndigo/log` channel. */
    log?: (message: string) => void;
    /**
     * Lifecycle sink: called synchronously for each slot spawn (`spawned`)
     * and exit (`exited`, including crash/respawn exits). Throwing callbacks
     * are caught and logged — they never disturb supervision.
     */
    onSlotEvent?: (event: ClusterSlotEvent) => void;
}

/**
 * One slot lifecycle event emitted to {@link ClusterRunnerInit.onSlotEvent}.
 *
 * @example
 * ```ts
 * const event: ClusterSlotEvent = {
 *     type: 'spawned',
 *     slot: 0,
 *     pid: 4242,
 *     exitCode: null,
 *     restarts: 0,
 * };
 * ```
 */
export interface ClusterSlotEvent {
    /** `spawned` when a child starts; `exited` when it terminates. */
    readonly type: 'spawned' | 'exited';
    /** 0-based slot index. */
    readonly slot: number;
    /** The operating-system process id of the child this event is about. */
    readonly pid: number;
    /** The child's exit code on `exited`; `null` on `spawned`. */
    readonly exitCode: number | null;
    /** How many times this slot has been respawned so far. */
    readonly restarts: number;
}

/**
 * A snapshot of one slot's state.
 *
 * @example
 * ```ts
 * const snapshot = result.slots[0];
 * // { slot: 0, pid: 4242, status: 'running', exitCode: null, restarts: 0 }
 * ```
 */
export interface ClusterSlotSnapshot {
    /** 0-based slot index. */
    readonly slot: number;
    /** The current child pid (live via `runner.slots()`), `null` between respawns / after exit. */
    readonly pid: number | null;
    /** Lifecycle status. */
    readonly status: 'starting' | 'running' | 'stopping' | 'exited';
    /** Exit code of the most recent run, `null` while first starting. */
    readonly exitCode: number | null;
    /** How many times this slot has been respawned. */
    readonly restarts: number;
}

/**
 * Why the cluster stopped.
 *
 * @example
 * ```ts
 * const reason: ClusterStopReason = 'stopped';
 * ```
 */
export type ClusterStopReason = 'stopped' | 'aborted' | 'crash-loop';

/**
 * The cluster outcome.
 *
 * @example
 * ```ts
 * const result: ClusterRunResult = { exitCode: 0, reason: 'stopped', slots: [] };
 * ```
 */
export interface ClusterRunResult {
    /**
     * Process exit code: after a clean stop, the worst final drain child code
     * (recovered crashes do not count; `0` by default); abort and crash-loop
     * outcomes pin `1` or the worst observed child code.
     */
    readonly exitCode: number;
    /** Why the cluster stopped. */
    readonly reason: ClusterStopReason;
    /** Final slot states. */
    readonly slots: readonly ClusterSlotSnapshot[];
}
