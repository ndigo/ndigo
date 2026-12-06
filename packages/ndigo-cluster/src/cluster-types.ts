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
     * Sends a signal (e.g. `SIGTERM`) to the child.
     *
     * @param signal - The signal to send.
     */
    signal(signal: NodeJS.Signals): void;
    /** Force-kills the child (`SIGKILL`). */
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
 * const child = spawner({ command: ['node', 'dist/main.js'], env: { ...process.env } });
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
 * const options: ClusterRunnerOptions = { size: 2, command: ['node', 'dist/main.js'] };
 * const runner = new ClusterRunner(options);
 * const result = await runner.run();
 * ```
 */
export interface ClusterRunnerOptions {
    /** Number of worker slots (≥ 1). */
    size: number;
    /** The child command (argv), e.g. `['node', 'dist/main.js']`. */
    command: string[];
    /** Working directory for the children; defaults to the parent's cwd. */
    cwd?: string;
    /** Base environment for every child; slot variables are overlaid. */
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
     * is force-killed (default 10 000 ms, the `gracefulShutdown` precedent).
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
    /** The current child pid, `null` between respawns. */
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
    /** Process exit code: `0` after a clean stop, `1` otherwise. */
    readonly exitCode: number;
    /** Why the cluster stopped. */
    readonly reason: ClusterStopReason;
    /** Final slot states. */
    readonly slots: readonly ClusterSlotSnapshot[];
}
