/**
 * The cluster supervisor: replicated worker slots with signal
 * relay, graceful drains, and bounded-backoff restarts.
 *
 * `@ndigo/cluster` is a **supervisor, not a coordinator** — every slot runs
 * the same application process and lets the existing contracts arbitrate
 * single-executor work (job leases, `@scheduled({ lock })`).
 * This package owns only the process shell: spawn N children with
 * slot identity env, forward `SIGINT`/`SIGTERM` into each child's **own**
 * graceful shutdown, and respawn crashed slots with exponential backoff
 * inside a fail-closed crash-loop window.
 *
 * The spawner and signal host are injectable so the lifecycle is testable
 * without processes; the default spawner uses `node:child_process` and the
 * default signal host is `process` itself. The default logger is
 * `@ndigo/log` (the `ndigo-cluster:runner` channel).
 */
import { getLogger } from '@ndigo/log';
import { Deque } from '@ndigo/core';
import { delay } from '@ndigo/util';
import type {
    ClusterChild,
    ClusterSlotEvent,
    ClusterSlotSnapshot,
    ClusterSpawner,
    ClusterSignalHost,
    ClusterRunnerInit,
    ClusterRunResult,
    ClusterStopReason,
} from './cluster-types.js';
import { describeError, PROCESS_SIGNAL_HOST, PROCESS_SPAWNER } from './_cluster-helpers.js';
import type { SlotState } from './_cluster-helpers.js';

export * from './cluster-types.js';

const logger = getLogger('ndigo-cluster:runner');

/**
 * Default supervisor drain deadline: 2 s of slack over the Node platform's
 * 10 000 ms `gracefulShutdown` budget so the slot's own teardown deadline
 * fires first. Raise `shutdownTimeoutMs` alongside the child budget.
 */
export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 12_000;

/**
 * The cluster supervisor. Construct with
 * {@link ClusterRunnerInit}, then `await run()`; the returned result
 * carries the resolved exit code and per-slot snapshots.
 *
 * @example
 * ```ts
 * import { ClusterRunner } from '@ndigo/cluster';
 *
 * const runner = new ClusterRunner({ size: 2, command: ['node', 'dist/main.js'], basePort: 3000 });
 *
 * // A runner stopped up front finishes without spawning a child per slot.
 * await runner.stop();
 * const result = await runner.run();
 *
 * console.log(result.exitCode); // 0
 * console.log(result.reason); // 'stopped'
 * console.log(result.slots.map((slot) => slot.status)); // [ 'exited', 'exited' ]
 * ```
 */
export class ClusterRunner {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "ClusterRunner".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object ClusterRunner]"
     */
    get [Symbol.toStringTag](): string {
        return 'ClusterRunner';
    }

    readonly #config: Required<
        Pick<ClusterRunnerInit, 'shutdownTimeoutMs' | 'restartBaseMs' | 'restartMaxMs' | 'restartJitter'>
    > & {
        size: number;
        command: string[];
        cwd?: string;
        env?: Record<string, string>;
        basePort?: number;
        ports?: number[];
        signals: NodeJS.Signals[];
        maxRestartsPerWindow: number;
        restartWindowMs: number;
    };
    readonly #clock: () => number;
    readonly #spawner: ClusterSpawner;
    readonly #signalHost: ClusterSignalHost;
    readonly #log: (message: string) => void;
    readonly #onSlotEvent: ((event: ClusterSlotEvent) => void) | undefined;

    readonly #slots: SlotState[] = [];
    #stopping = false;
    #aborted = false;
    #reason: ClusterStopReason = 'stopped';
    #exitCode = 0;

    /**
     * @param init - Cluster sizing, command, and tuning.
     * @throws On invalid size or an empty command.
     */
    constructor(init: ClusterRunnerInit) {
        if (init === null || typeof init !== 'object') {
            throw new TypeError('ClusterRunner: options are required');
        }
        if (!Number.isInteger(init.size) || init.size < 1) {
            throw new TypeError(`ClusterRunner: size must be a positive integer, got ${String(init.size)}`);
        }
        if (!Array.isArray(init.command) || init.command.length === 0 || typeof init.command[0] !== 'string') {
            throw new TypeError('ClusterRunner: command must be a non-empty argv array');
        }
        if (init.ports !== undefined && init.ports.length !== init.size) {
            throw new TypeError(`ClusterRunner: ports (${init.ports.length}) must match size (${init.size})`);
        }
        this.#config = {
            size: init.size,
            command: [...init.command],
            cwd: init.cwd,
            env: init.env === undefined ? undefined : { ...init.env },
            basePort: init.basePort,
            ports: init.ports,
            signals: init.signals ?? ['SIGINT', 'SIGTERM'],
            shutdownTimeoutMs: init.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS,
            restartBaseMs: init.restartBaseMs ?? 500,
            restartMaxMs: init.restartMaxMs ?? 30_000,
            restartJitter: init.restartJitter ?? 0.2,
            maxRestartsPerWindow: init.maxRestartsPerWindow ?? 5,
            restartWindowMs: init.restartWindowMs ?? 60_000,
        };
        this.#clock = init.clock ?? Date.now;
        this.#spawner = init.spawner ?? PROCESS_SPAWNER;
        this.#signalHost = init.signalHost ?? PROCESS_SIGNAL_HOST;
        this.#log = init.log ?? ((message: string) => logger.info(message));
        this.#onSlotEvent = init.onSlotEvent;
    }

    /**
     * Runs the cluster: installs the signal handlers, spawns every slot,
     * and resolves when the cluster stops (signal, {@link ClusterRunner.stop},
     * {@link ClusterRunner.abort}, or a crash-loop trip). Each slot's
     * supervise loop is bound to a per-slot {@link ClusterChild} handle.
     *
     * @returns The cluster outcome.
     */
    async run(): Promise<ClusterRunResult> {
        let received = 0;
        const handlers: { signal: NodeJS.Signals; handler: () => void }[] = [];
        for (const signal of this.#config.signals) {
            const handler = (): void => {
                received += 1;
                if (received === 1) {
                    void this.stop();
                } else {
                    this.#log(`second signal — immediate abort`);
                    void this.abort();
                }
            };
            this.#signalHost.on(signal, handler);
            handlers.push({ signal, handler });
        }

        for (let slot = 0; slot < this.#config.size; slot += 1) {
            this.#slots.push(this.#newSlot(slot));
        }
        try {
            await Promise.all(this.#slots.map((state) => state.loop));
            // The worst child exit code decides a CLEAN stop (0 unless a
            // child failed while draining). An abort or crash-loop outcome
            // pins its own exit code (1) — child kill codes never override it.
            if (this.#reason === 'stopped') {
                // Clean stop: decide the code from the FINAL drain results
                // only. An earlier crash that was recovered (respawned) left
                // its code in history; the slot's final clean exit is 0.
                this.#exitCode = this.#cleanStopExitCode();
            }
        } finally {
            for (const { signal, handler } of handlers) {
                this.#signalHost.removeHandler(signal, handler);
            }
        }
        return {
            exitCode: this.#exitCode,
            reason: this.#reason,
            slots: this.#slotSnapshots(),
        };
    }

    /**
     * Live per-slot snapshots — same shape as `ClusterRunResult.slots`, but
     * readable while `run()` is still active: `pid` is the current child's
     * pid, `status` its lifecycle state. Useful for supervisors, readiness
     * probes, and tests that need live pids without app logging.
     *
     * @returns A fresh snapshot per slot in slot order.
     */
    slots(): readonly ClusterSlotSnapshot[] {
        return this.#slotSnapshots();
    }

    #slotSnapshots(): ClusterSlotSnapshot[] {
        return this.#slots.map((state) => ({
            slot: state.slot,
            pid: state.child === null ? null : state.child.pid,
            status: state.status,
            exitCode: state.exitCode,
            restarts: state.restarts,
        }));
    }

    #cleanStopExitCode(): number {
        let worst = 0;
        for (const state of this.#slots) {
            if (state.exitCode !== null && state.exitCode > worst) {
                worst = state.exitCode;
            }
        }
        return worst;
    }

    #emitSlotEvent(event: ClusterSlotEvent): void {
        if (this.#onSlotEvent === undefined) {
            return;
        }
        try {
            this.#onSlotEvent(event);
        } catch (error) {
            this.#log(`slot ${event.slot}: onSlotEvent callback failed — ${describeError(error)}`);
        }
    }

    /**
     * Deliberate graceful stop — the programmatic equivalent of the first
     * relayed signal. Every child receives `SIGTERM`; a child that does not
     * exit within the shutdown deadline is force-killed. Never respawns.
     */
    async stop(): Promise<void> {
        if (this.#stopping) {
            return;
        }
        this.#stopping = true;
        this.#reason = 'stopped';
        const children = this.#slots.map((state) => state.child).filter((child) => child !== null) as ClusterChild[];
        for (const child of children) {
            child.signal('SIGTERM');
        }
        // Track which children actually exit within the deadline; the rest
        // are force-killed. (The supervise loops settle on their own exit
        // observation; `run()` aggregates exit codes once they do.)
        const exited = new Set<ClusterChild>();
        const deadline = this.#clock() + this.#config.shutdownTimeoutMs;
        // Timers created by the losing branch of a race still hold the
        // process open — every race timer is collected and cleared once the
        // drain settles (a 10 s residual timer would otherwise keep a
        // supervisor process alive after a clean stop).
        const raceTimers: NodeJS.Timeout[] = [];
        try {
            for (const child of children) {
                const remaining = deadline - this.#clock();
                if (remaining <= 0) {
                    break;
                }
                // oxlint-disable-next-line no-await-in-loop -- children drain sequentially against the shared deadline; the remaining budget informs each next wait
                await Promise.race([
                    child.waitForExit().then(() => {
                        exited.add(child);
                    }),
                    new Promise<void>((resolve) => {
                        raceTimers.push(setTimeout(resolve, remaining));
                    }),
                ]);
                const armed = raceTimers.pop();
                if (armed !== undefined) {
                    clearTimeout(armed); // the armed timer is done either way
                }
            }
        } finally {
            for (const timer of raceTimers) {
                clearTimeout(timer);
            }
        }
        for (const child of children) {
            if (!exited.has(child)) {
                this.#log('child did not exit in time — SIGKILL');
                child.kill();
            }
        }
    }

    /**
     * Immediate abort — the programmatic equivalent of a second signal:
     * all children are force-killed and the result carries exit code `1`.
     */
    async abort(): Promise<void> {
        this.#teardown('aborted', 1);
    }

    /**
     * Fail-closed teardown shared by the operator abort, the crash-loop
     * guard and a spawn failure: every slot's current child is killed so
     * no sibling can keep the cluster alive, `#stopping`/`#aborted` are
     * set (never respawn), and the reason + exit code are pinned. The
     * first teardown wins; a later one (e.g. a second abort call) is a
     * no-op. The settle of every supervise loop is guaranteed: a killed
     * child resolves its `waitForExit`, and a slot mid-backoff observes
     * `#aborted` on its next poll, so `run()`'s `Promise.all` never hangs
     * on a tripped cluster.
     */
    #teardown(reason: ClusterStopReason, exitCode: number, message?: string): void {
        if (this.#aborted) {
            return;
        }
        this.#aborted = true;
        this.#stopping = true;
        this.#reason = reason;
        this.#exitCode = exitCode;
        if (message !== undefined) {
            this.#log(message);
        }
        for (const state of this.#slots) {
            const child = state.child;
            if (child !== null) {
                child.kill();
            }
        }
    }

    #newSlot(slot: number): SlotState {
        const state: SlotState = {
            slot,
            child: null,
            status: 'starting',
            exitCode: null,
            restarts: 0,
            restartTimes: new Deque<number>(),
            loop: Promise.resolve().then(() => this.#supervise(state)),
        };
        return state;
    }

    /**
     * The per-slot lifecycle: spawn → await exit → respawn with backoff
     * (unless stopping) → settle.
     */
    async #supervise(state: SlotState): Promise<void> {
        for (;;) {
            if (this.#stopping || this.#aborted) {
                state.status = 'exited';
                return;
            }
            let child: ClusterChild;
            try {
                child = this.#spawnSlot(state);
            } catch (error) {
                // A spawning failure (e.g. a missing binary) is fail-closed:
                // the cluster cannot run, and siblings must not be orphaned.
                // oxlint-disable-next-line no-await-in-loop -- the supervise loop settles after a terminal spawn failure
                this.#teardown(
                    'aborted',
                    1,
                    `slot ${state.slot}: spawn failed — ${describeError(error)}; aborting the cluster`
                );
                return;
            }
            state.child = child;
            state.status = 'running';
            this.#emitSlotEvent({
                type: 'spawned',
                slot: state.slot,
                pid: child.pid,
                exitCode: null,
                restarts: state.restarts,
            });
            // oxlint-disable-next-line no-await-in-loop -- the supervise loop is inherently sequential: a slot's lifecycle waits on its child
            const code = await child.waitForExit();
            const exitedPid = child.pid;
            state.exitCode = code;
            state.child = null;
            state.status = 'exited';
            this.#emitSlotEvent({
                type: 'exited',
                slot: state.slot,
                pid: exitedPid,
                exitCode: code,
                restarts: state.restarts,
            });
            if (this.#stopping || this.#aborted) {
                return; // deliberate — never respawn
            }
            // oxlint-disable-next-line no-await-in-loop -- same per-slot lifecycle: the restart decision must follow the exit
            if (!(await this.#scheduleRestart(state))) {
                // Fail-closed: the crash-loop guard trips the WHOLE cluster
                // — siblings are killed so they cannot outlive the trip (the
                // previous code merely set #aborted, hanging `run()` forever),
                // and the highest observed child code survives (floor 1) so a
                // sibling's real failure is not masked by the trip code.
                const observed = this.#slots.reduce((max, slot) => Math.max(max, slot.exitCode ?? 0), 0);
                this.#teardown(
                    'crash-loop',
                    Math.max(1, observed),
                    `slot ${state.slot} exceeded ${this.#config.maxRestartsPerWindow} restarts per ` +
                        `${this.#config.restartWindowMs}ms — crash-loop guard trips the cluster`
                );
                return;
            }
        }
    }

    /**
     * Respawn control: consume the slot's restart window and wait the
     * backoff for attempt N. Returns `false` when the window budget is
     * exhausted (fail-closed: no churn, the cluster trips).
     */
    async #scheduleRestart(state: SlotState): Promise<boolean> {
        const now = this.#clock();
        const windowStart = now - this.#config.restartWindowMs;
        while (state.restartTimes.length > 0 && (state.restartTimes.peekFront() as number) <= windowStart) {
            state.restartTimes.shift();
        }
        if (state.restartTimes.length >= this.#config.maxRestartsPerWindow) {
            // The trip message is logged once by #teardown in #supervise.
            return false;
        }
        state.restartTimes.push(now);
        state.restarts += 1;
        const backoff = this.#backoff(state.restarts - 1);
        // Cancellable: an in-progress backoff must not delay a stop (a 30 s
        // respawn timer would otherwise hold the supervisor process open).
        // Polled in ≤100 ms chunks so the lifecycle state is re-checked.
        let remaining = backoff;
        while (remaining > 0 && !this.#stopping && !this.#aborted) {
            const step = Math.min(100, remaining);
            // oxlint-disable-next-line no-await-in-loop -- the chunked backoff must observe the lifecycle between waits
            await this.#delay(step);
            remaining -= step;
        }
        return true;
    }

    /**
     * Exponential backoff with jitter, mirroring the reconnect policy
     * (`base × 2^attempt`, clamped, jittered within the cap).
     *
     * @param attempt - Zero-based respawn attempt for this slot.
     * @returns The wait in milliseconds.
     */
    #backoff(attempt: number): number {
        const base = this.#config.restartBaseMs;
        const max = this.#config.restartMaxMs;
        const jitter = this.#config.restartJitter;
        const exponential = Math.min(base * Math.pow(2, attempt), max);
        return Math.min(max, exponential * (1 - jitter + Math.random() * 2 * jitter));
    }

    #spawnSlot(state: SlotState): ClusterChild {
        // Base environment is the supervisor's process.env overlaid with the
        // configured env — the same full record for custom spawners too
        // (previously only the default spawner merged process.env).
        const env: Record<string, string> = {};
        for (const [key, value] of Object.entries(process.env)) {
            if (value !== undefined) {
                env[key] = value;
            }
        }
        if (this.#config.env !== undefined) {
            for (const [key, value] of Object.entries(this.#config.env)) {
                env[key] = value;
            }
        }
        env.NDIGO_CLUSTER_SLOT = String(state.slot);
        env.NDIGO_CLUSTER_SIZE = String(this.#config.size);
        if (this.#config.basePort !== undefined || this.#config.ports !== undefined) {
            const ports = this.#config.ports;
            const port = ports?.[state.slot] ?? (this.#config.basePort ?? 0) + state.slot;
            env.PORT = String(port);
        }
        this.#log(`slot ${state.slot}: spawning pid via ${this.#config.command[0]}…`);
        return this.#spawner({
            command: this.#config.command,
            cwd: this.#config.cwd,
            env,
        });
    }

    async #delay(ms: number): Promise<void> {
        if (ms <= 0) {
            return;
        }
        await delay(ms);
    }
}

/**
 * Runs a cluster to completion and returns the outcome — the top-level
 * entry for applications that have nothing else after the cluster; the
 * `ndigo serve --cluster <n>` CLI invokes this under the hood.
 *
 * @param options - Cluster sizing, command, and tuning.
 * @returns The cluster outcome.
 *
 * @example
 * ```ts
 * const result = await runCluster({ size: 2, command: ['node', 'dist/main.js'] });
 * ```
 */
export function runCluster(options: ClusterRunnerInit): Promise<ClusterRunResult> {
    return new ClusterRunner(options).run();
}
