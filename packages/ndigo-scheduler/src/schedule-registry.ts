/**
 * Schedule registry: collects and manages declared schedules.
 */
import { FrameworkError } from '@ndigo/core';
import type { AsyncDestroyable } from '@ndigo/factory';
import type { ApplicationContext } from '@ndigo/context';
import { getErrorMessage } from '@ndigo/util';
import { TASK_SCHEDULER } from './context-tokens';
import { assertLockName, scheduledSpec } from './scheduled';
import { NormalizedScheduledSpec, type LockNameResolver } from './spec';
import { scheduleFromSpec } from './schedule';
import { ScheduledTaskDefinition, TaskScheduler, likeTaskScheduler } from './task-scheduler';
import { instrumentTask } from './telemetry';

/**
 * The name a scanned `@scheduled` method registers under: `<entryName>.<methodName>`.
 * `TaskScheduler.taskNames()`, `getStats(name)`, and the scheduler spans use it,
 * so a test can address a task without guessing the string.
 *
 * @param entryName - The application-context entry name that owns the method.
 * @param methodName - The decorated method name.
 * @returns The registered task name.
 *
 * @example
 * scheduledTaskName('maintenance', 'purge'); // 'maintenance.purge'
 */
export function scheduledTaskName(entryName: string, methodName: string): string {
    return `${entryName}.${methodName}`;
}

/**
 * Options for constructing a {@link ScheduleRegistry}.
 *
 * @example
 * ```ts
 * const init: ScheduleRegistryInit = { autoStart: false };
 * ```
 */
export interface ScheduleRegistryInit {
    /**
     * Whether the lifecycle refresh auto-starts the scheduler and scans the
     * context (`ManagedLifecycle.isAutoStartup`).
     *
     * When omitted, the registry reads the `scheduler.autoStart` environment
     * property from the application context (a boolean, or `'true'`/`'false'`
     * from config files or the environment); absent means `true`. Set `false`
     * in a context that must not run background tasks (a stdio MCP server, a
     * test) and drive it manually with `scan(context, scheduler)` or `start()`.
     * An explicit option wins over the property.
     */
    readonly autoStart?: boolean;
}

/**
 * Narrows metadata values to normalized schedule specs. The value was
 * validated and written by `@scheduled` at decoration time; this guard is
 * the boundary check before reading its fields.
 *
 * @param value - The metadata value to test.
 * @returns Whether the value is a normalized schedule spec with a trigger.
 */
const likeNormalizedSpec = (value: unknown): value is NormalizedScheduledSpec => {
    if (value === null || typeof value !== 'object') {
        return false;
    }
    const spec = value as NormalizedScheduledSpec; // written by @scheduled after decoration-time validation
    return spec.cron !== undefined || spec.fixedRateMs !== undefined || spec.fixedDelayMs !== undefined;
};

/**
 * Discovers `@scheduled` methods on application-context entries, registers
 * them (telemetry-wrapped) with the context's `taskScheduler` entry, and
 * manages the scheduler's lifecycle.
 *
 * As a container entry it is driven by the factory lifecycle:
 * registered by `NodeAutoConfiguration`, injected with the context via
 * `ApplicationContextAware`, **auto-started on refresh** (`ManagedLifecycle`),
 * and stopped/destroyed on context close — zero extra wiring for Node apps.
 *
 * Scan model mirrors the handler-mapping scan (`Object.keys(context)` →
 * per-name value): every entry instance's class metadata is read through
 * `Symbol.metadata`, and each `schedule:scheduled:<method>` entry is bound to its
 * owner instance. A `@scheduled` class registered as a prototype (not an
 * instance) has no resolvable owner and fails start loudly.
 *
 * @example
 * ```ts
 * import { GenericApplicationContext } from '@ndigo/context';
 * import { ScheduleRegistry, TaskScheduler, scheduled } from '@ndigo/scheduler';
 *
 * class Reports {
 *     @scheduled({ fixedRate: 60_000 })
 *     refresh(): void {}
 * }
 *
 * const context = new GenericApplicationContext('reports');
 * context.setValue('reports', new Reports());
 * const registry = new ScheduleRegistry();
 * registry.scan(context, new TaskScheduler());
 *
 * console.log(registry.tasks.map((task) => task.name)); // ['reports.refresh']
 * ```
 */
export class ScheduleRegistry implements AsyncDestroyable {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "ScheduleRegistry".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object ScheduleRegistry]"
     */
    get [Symbol.toStringTag](): string {
        return 'ScheduleRegistry';
    }

    #applicationContext: ApplicationContext | null = null;
    #scheduler: TaskScheduler | null = null;
    #tasks: ScheduledTaskDefinition[] = [];
    readonly #autoStart: boolean | undefined;

    /**
     * @param init - Registry options (`autoStart`, default from `scheduler.autoStart`).
     */
    constructor(init: ScheduleRegistryInit = {}) {
        this.#autoStart = init.autoStart;
    }

    /**
     * Whether the lifecycle has started the scheduler runtime.
     */
    isRunning = false;

    /**
     * Lifecycle ordering (factory `Phased` contract).
     */
    readonly phase = 0;

    /**
     * Auto-start on refresh (factory `ManagedLifecycle` contract): the
     * constructor option when given, otherwise the `scheduler.autoStart`
     * environment property of the application context, defaulting to `true`.
     */
    get isAutoStartup(): boolean {
        if (this.#autoStart !== undefined) {
            return this.#autoStart;
        }
        const raw = this.#applicationContext?.environment?.getProperty('scheduler.autoStart');
        if (typeof raw === 'boolean') {
            return raw;
        }
        if (typeof raw === 'string') {
            return raw.toLowerCase() !== 'false';
        }
        return true;
    }

    /**
     * Whether this registry has been destroyed.
     */
    destroyed = false;

    /**
     * The tasks discovered by the last scan.
     */
    get tasks(): readonly ScheduledTaskDefinition[] {
        return [...this.#tasks];
    }

    /**
     * Container injection: stores the context for the auto-start scan.
     *
     * @param applicationContext - The application context.
     */
    setApplicationContext(applicationContext: ApplicationContext): void {
        this.#applicationContext = applicationContext;
    }

    /**
     * ManagedLifecycle start: scans the context, registers telemetry-wrapped
     * tasks with the `taskScheduler` entry, and starts the timer loop.
     *
     * Idempotent; scans once per lifecycle (double-init guard on the
     * underlying scan).
     *
     * @throws When no context is bound or the context has
     *   no `taskScheduler` entry (the node platform provides one).
     */
    start(): void {
        if (this.isRunning) {
            return;
        }
        if (this.destroyed) {
            throw new FrameworkError('ScheduleRegistry has been destroyed — a destroyed registry cannot restart');
        }
        const context = this.#applicationContext;
        if (context === null) {
            throw new FrameworkError(
                'ScheduleRegistry: no application context — the container injects it via ApplicationContextAware before start'
            );
        }
        if (!context.hasValue(TASK_SCHEDULER)) {
            throw new FrameworkError(
                `ScheduleRegistry: no '${TASK_SCHEDULER.description}' entry — register the Node auto-configuration (NodeAutoConfiguration) to provision the scheduler`
            );
        }
        const scheduler = context.getValue(TASK_SCHEDULER);
        if (!likeTaskScheduler(scheduler)) {
            throw new FrameworkError(`ScheduleRegistry: '${TASK_SCHEDULER.description}' is not a TaskScheduler`);
        }

        this.#scheduler = scheduler;
        this.#registerAll(context, scheduler);
        scheduler.start();
        this.isRunning = true;
    }

    /**
     * ManagedLifecycle stop: stops the timer loop and unregisters the scanned
     * tasks. In-flight runs continue; `destroy` drains them.
     *
     * Unlike {@link ScheduleRegistry.close}, stop keeps the context and
     * scheduler bindings so a subsequent `start()` can re-scan and resume —
     * lifecycle stop/start cycles on the same registry are supported.
     */
    stop(): void {
        if (!this.isRunning) {
            return;
        }
        this.#scheduler?.stop();
        this.#unregisterTasks();
        this.isRunning = false;
    }

    /**
     * Container teardown: stops and drains, then marks destroyed. The
     * container does not await the drain (context close is synchronous).
     */
    async destroy(): Promise<void> {
        if (this.destroyed) {
            return;
        }
        this.destroyed = true;
        // Drain in the background — the container's close is synchronous and
        // will not await this (graceful shutdown reaps it via the resources).
        void this.#scheduler?.destroy();
        this.close();
        this.isRunning = false;
    }

    /**
     * Scans the application context and registers every scheduled method
     * with the given scheduler (manual alternative to the lifecycle start).
     *
     * Named `scan`, not `init` — the DI container auto-invokes `init` on
     * any entry implementing that shape (Initializable), which would collide.
     *
     * @param applicationContext - The context whose entries are scanned.
     * @param scheduler - The scheduler tasks are registered with.
     * @throws When already initialized or a scheduled
     *   method's owner cannot be resolved.
     */
    scan(applicationContext: ApplicationContext, scheduler: TaskScheduler): void {
        if (this.#tasks.length > 0) {
            throw new FrameworkError(
                'ScheduleRegistry has already been initialized — call close() first or create a fresh instance'
            );
        }
        this.#applicationContext = applicationContext;
        this.#scheduler = scheduler;
        this.#registerAll(applicationContext, scheduler);
    }

    /**
     * Unregisters the discovered tasks and releases the bound context —
     * full teardown; the registry can be re-bound via
     * `setApplicationContext` (or a fresh lifecycle pass).
     */
    close(): void {
        this.#unregisterTasks();
        this.#applicationContext = null;
        this.#scheduler = null;
    }

    /**
     * Removes the scanned tasks from the bound scheduler.
     */
    #unregisterTasks(): void {
        if (this.#scheduler !== null) {
            for (const task of this.#tasks) {
                this.#scheduler.unregister(task.name);
            }
        }
        this.#tasks = [];
    }

    #registerAll(applicationContext: ApplicationContext, scheduler: TaskScheduler): void {
        this.#tasks = [];
        for (const name of Object.keys(applicationContext)) {
            const value = applicationContext.getValue(name);
            if (value === null || (typeof value !== 'object' && typeof value !== 'function')) {
                continue;
            }
            this.#scanValue(applicationContext, name, value, scheduler);
        }
    }

    /**
     * Reads one context value's schedule metadata and registers matched
     * methods, binding each run to its owner instance.
     *
     * @param applicationContext - The context the schedules were scanned from (lock resolvers read it).
     * @param name - The context entry name (task names are `<name>.<method>`).
     * @param value - The entry value.
     * @param scheduler - The scheduler to register with.
     */
    #scanValue(applicationContext: ApplicationContext, name: string, value: unknown, scheduler: TaskScheduler): void {
        if (typeof value === 'function') {
            const hasScheduledMethods = scheduledSpec.members(value).length > 0;
            if (hasScheduledMethods) {
                throw new FrameworkError(
                    `ScheduleRegistry: entry '${name}' has @scheduled methods but is registered as a class, not an ` +
                        'instance — register an instance so the task owner can be resolved'
                );
            }
            return;
        }

        const owner = value as Record<string, unknown>;
        for (const methodName of scheduledSpec.members(value)) {
            const raw = scheduledSpec.of(value, methodName);
            if (!likeNormalizedSpec(raw)) {
                continue;
            }
            const method = owner[methodName];
            const taskName = scheduledTaskName(name, methodName);
            if (typeof method !== 'function') {
                throw new FrameworkError(
                    `ScheduleRegistry: '${taskName}' is marked @scheduled but is not a callable method`
                );
            }

            // A literal lock name is validated at decoration time; a resolver
            // reads the context now and its result passes the same validator.
            const lockKey =
                raw.lockKey ??
                (raw.lockKeyResolver === undefined
                    ? undefined
                    : this.#resolveLockKey(raw.lockKeyResolver, applicationContext, `${name}.${methodName}`));

            const definition: ScheduledTaskDefinition = {
                name: taskName,
                schedule: scheduleFromSpec(raw),
                maxRunTimeMs: raw.maxRunTimeMs,
                lockKey,
                lockWaitMs: raw.lockWaitMs,
                lockWaitStepMs: raw.lockWaitStepMs,
                lockTTLMs: raw.lockTTLMs,
                oncePerFire: raw.oncePerFire,
                // The fire instant (the `tick(now)` argument, or the timer's due time)
                // is passed as the method's first argument for deterministic tasks.
                run: (at: Date) => (method as Function).call(owner, at),
            };
            scheduler.register(instrumentTask(definition));
            this.#tasks.push(definition);
        }
    }

    /**
     * Resolves a `lock` resolver against the application context and validates
     * the returned name with the same rule a literal follows.
     *
     * @param resolver - The resolver declared on `@scheduled`.
     * @param applicationContext - The context being scanned.
     * @param taskName - The task name (`<entry>.<method>`) for diagnostics.
     * @returns The resolved lock name.
     * @throws `FrameworkError` when the resolver throws or returns an invalid name.
     */
    #resolveLockKey(resolver: LockNameResolver, applicationContext: ApplicationContext, taskName: string): string {
        let key: unknown;
        try {
            key = resolver(applicationContext);
        } catch (error) {
            throw new FrameworkError(
                `ScheduleRegistry: task '${taskName}' lock resolver failed — ${getErrorMessage(error)}`,
                { cause: error }
            );
        }
        try {
            return assertLockName(key, `ScheduleRegistry`);
        } catch (error) {
            throw new FrameworkError(
                `ScheduleRegistry: task '${taskName}' lock resolver returned an invalid lock name ${JSON.stringify(key)} — use [A-Za-z0-9._:-] characters`,
                { cause: error }
            );
        }
    }
}
