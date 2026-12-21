/**
 * `JobHandlerRegistry` — discovers `@jobHandler` methods and holds handlers.
 */
import { FrameworkError } from '@ndigo/core';
import { like } from '@ndigo/util/types';
import type { ApplicationContext } from '@ndigo/context';
import type { AsyncDestroyable } from '@ndigo/factory';
import { jobHandlerSpec, type JobHandler, type JobHandlerMetadata } from './job-handler';

/**
 * One registered handler, ready to execute.
 *
 * @example
 * ```ts
 * const value = {} as RegisteredJobHandler;
 * ```
 */
export interface RegisteredJobHandler {
    /** The job type served. */
    type: string;
    /** `<entryName>.<methodName>` — diagnostics and spans. */
    name: string;
    /** Attempts allowed before terminal failure, when declared. */
    maxAttempts?: number;
    /** Per-execution timeout, when declared. */
    timeoutMs?: number;
    /** The handler function. */
    run: JobHandler;
}

/**
 * Holds the job-type → handler mapping. Two registration paths:
 *
 * - **Declarative** — `@jobHandler('type')` methods on entries are discovered
 *   when the registry starts (container lifecycle: `ManagedLifecycle`, phase 0,
 *   auto-start; the runner starts in phase 10, after the scan).
 * - **Programmatic** — {@link register} for functional handlers and tests.
 *
 * Duplicate types, handlers on class (not instance) registrations, and
 * non-callable members all fail loud at start.
 *
 * @example
 * ```ts
 * import { JobHandlerRegistry } from '@ndigo/jobs';
 *
 * const registry = new JobHandlerRegistry();
 * const handled: string[] = [];
 * registry.register('email.send', async (payload) => {
 *     handled.push((payload as { to: string }).to);
 * });
 *
 * const handler = registry.get('email.send');
 * await handler?.run(
 *     { to: 'ada@example.com' },
 *     { jobId: 'job-1', type: 'email.send', attempt: 1, maxAttempts: 3, signal: new AbortController().signal },
 * );
 *
 * console.log(handled); // ['ada@example.com']
 * ```
 */
export class JobHandlerRegistry implements AsyncDestroyable {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "JobHandlerRegistry".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object JobHandlerRegistry]"
     */
    get [Symbol.toStringTag](): string {
        return 'JobHandlerRegistry';
    }

    #applicationContext: ApplicationContext | null = null;
    readonly #handlers = new Map<string, RegisteredJobHandler>();

    /**
     * Whether the lifecycle has started the scan.
     */
    isRunning = false;

    /**
     * Lifecycle ordering: scanned before the runner (phase 10).
     */
    readonly phase = 0;

    /**
     * Auto-start on refresh (factory `ManagedLifecycle` contract).
     */
    readonly isAutoStartup = true;

    /**
     * Whether this registry has been destroyed.
     */
    destroyed = false;

    /**
     * The registered handlers, in registration order.
     *
     * @returns The handlers.
     */
    get handlers(): readonly RegisteredJobHandler[] {
        return [...this.#handlers.values()];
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
     * Registers one handler for a job type.
     *
     * @param type - The job type.
     * @param handler - The handler.
     * @param options - Optional `maxAttempts`/`timeoutMs` overrides.
     * @param name - Diagnostics name (defaults to `type`).
     * @throws When the type is already registered.
     */
    register(type: string, handler: JobHandler, options: JobHandlerMetadata = { type }, name = type): void {
        if (this.#handlers.has(type)) {
            throw new FrameworkError(
                `JobHandlerRegistry: duplicate handler for job type '${type}' — ` +
                    `'${name}' collides with '${this.#handlers.get(type)?.name}'`
            );
        }
        this.#handlers.set(type, {
            type,
            name,
            ...(options.maxAttempts !== undefined ? { maxAttempts: options.maxAttempts } : {}),
            ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
            run: handler,
        });
    }

    /**
     * Looks up the handler for a job type.
     *
     * @param type - The job type.
     * @returns The handler, or `undefined` when unregistered.
     */
    get(type: string): RegisteredJobHandler | undefined {
        return this.#handlers.get(type);
    }

    /**
     * ManagedLifecycle start: scans the bound context for `@jobHandler`
     * methods and registers them. Idempotent.
     *
     * @throws When no context is bound or a registration is
     *   invalid (class instead of instance, non-callable member, duplicate type).
     */
    start(): void {
        if (this.isRunning) {
            return;
        }
        if (this.destroyed) {
            throw new FrameworkError('JobHandlerRegistry has been destroyed — a destroyed registry cannot restart');
        }
        const context = this.#applicationContext;
        if (context === null) {
            throw new FrameworkError(
                'JobHandlerRegistry: no application context — the container injects it via ApplicationContextAware before start'
            );
        }
        for (const name of Object.keys(context)) {
            const value = context.getValue(name);
            if (value === null || (typeof value !== 'object' && typeof value !== 'function')) {
                continue;
            }
            this.#scanValue(name, value);
        }
        this.isRunning = true;
    }

    /**
     * ManagedLifecycle stop: clears the discovered registrations. Programmatic
     * registrations made before `start` are re-added on the next scan only if
     * they live on scanned entries; functional handlers must be re-registered.
     */
    stop(): void {
        if (!this.isRunning) {
            return;
        }
        // Map iterators tolerate deleting the current entry; every key is
        // visited exactly once, and stop() must clear them all.
        for (const type of this.#handlers.keys()) {
            this.#handlers.delete(type);
        }
        this.isRunning = false;
    }

    /**
     * Container teardown: releases the context and registrations.
     *
     * @returns A promise that resolves once the registry is destroyed.
     */
    async destroy(): Promise<void> {
        if (this.destroyed) {
            return;
        }
        this.destroyed = true;
        this.stop();
        this.#applicationContext = null;
    }

    #scanValue(name: string, value: unknown): void {
        if (typeof value === 'function') {
            const hasHandlers = jobHandlerSpec.members(value).length > 0;
            if (hasHandlers) {
                throw new FrameworkError(
                    `JobHandlerRegistry: entry '${name}' has @jobHandler methods but is registered as a class, not an ` +
                        'instance — register an instance so the handler owner can be resolved'
                );
            }
            return;
        }

        const owner = value as Record<string, unknown>;
        for (const methodName of jobHandlerSpec.members(value)) {
            const registration = jobHandlerSpec.of(value, methodName) as JobHandlerMetadata; // written by @jobHandler at decoration time
            if (registration === null || typeof registration !== 'object' || typeof registration.type !== 'string') {
                continue;
            }
            const method = owner[methodName];
            if (typeof method !== 'function') {
                throw new FrameworkError(
                    `JobHandlerRegistry: '${name}.${methodName}' is marked @jobHandler but is not a callable method`
                );
            }
            const handlerName = `${name}.${methodName}`;
            this.register(
                registration.type,
                (payload, context) => (method as JobHandler).call(owner, payload, context),
                registration,
                handlerName
            );
        }
    }
}

/**
 * Structural type guard for {@link JobHandlerRegistry} — the `like*`
 * convention used where an entry or option is verified before use (sibling of
 * {@link "job-driver".likeJobDriver | likeJobDriver}).
 *
 * @param value - The candidate value.
 * @returns Whether it exposes the registry seam (`get` + `register`).
 */
export const likeJobHandlerRegistry = (value: unknown): value is JobHandlerRegistry =>
    like({ get: Function, register: Function })(value);
