/**
 * Application-context lifecycle: refresh, teardown, and managed-value release.
 *
 * This layer owns the active flag and the close sequence. Teardown is
 * best-effort by contract: every step runs even when a listener or hook
 * throws, and each failure is reported before the next step.
 */
import { toError } from '@ndigo/util';
import { DefaultLifecycleCoordinator, LifecycleCoordinator } from '@ndigo/factory';
import { getLogger } from '@ndigo/log';
import { defineProperty, ownKeys } from './context-shared';
import { likeApplicationContext } from './context-interfaces';
import { AbstractContextFactoryWiring } from './_context-factory-wiring';

const logger = getLogger('ndigo-context:application-context');

/**
 * Base context layer that manages refresh and teardown.
 */
export abstract class AbstractContextLifecycle extends AbstractContextFactoryWiring {
    #isActive: boolean;
    #lifecycleCoordinator: LifecycleCoordinator | null;

    /** Whether the context has been destroyed. */
    destroyed!: boolean;
    /** Timestamp when the context was destroyed. */
    destroyedTimestamp?: number;

    /**
     * Creates a new lifecycle layer.
     *
     * @param name - The optional context name.
     */
    constructor(name?: string) {
        super(name);

        this.#isActive = false;
        this.#lifecycleCoordinator = null;

        defineProperty(this, 'destroyed', {
            value: false,
            configurable: true,
            enumerable: false,
            writable: false,
        });
        defineProperty(this, 'destroyedTimestamp', {
            value: -1,
            configurable: true,
            enumerable: false,
            writable: false,
        });
    }

    /**
     * Indicates whether the context has been refreshed and not yet closed.
     */
    get isActive(): boolean {
        return this.#isActive;
    }

    /**
     * Closes the context and all descendants.
     *
     * Teardown sequence: emit `context:close`, close each child, run the
     * lifecycle processor's `onClose`, destroy managed values, detach the
     * environment refresh subscription ({@link unsubscribeRefresh}), unhook
     * from the parent, mark `destroyed`/`destroyedTimestamp`, emit
     * `context:destroy`, then remove every listener.
     *
     * Exception-safe: a throwing listener or teardown hook is
     * reported and swallowed so the remaining steps still run — `destroyed`
     * is always set and children/entries are still torn down. Exceptions from
     * `context:close`/`context:destroy` listeners otherwise abort teardown
     * mid-way (the emitter re-throws when no `error` listener is attached).
     */
    close(): void {
        if (this.destroyed) {
            return;
        }

        try {
            this.emit('context:close', this);
        } catch (error) {
            this.#reportTeardownError(error);
        }

        // eslint-disable-next-line unicorn/no-useless-spread -- snapshot is required: child.close() splices this.children via removeChild during iteration
        for (const child of [...this.children]) {
            try {
                child.close();
            } catch (error) {
                this.#reportTeardownError(error);
            }
        }

        try {
            this.#lifecycleCoordinator?.onClose(this);
        } catch (error) {
            this.#reportTeardownError(error);
        }
        try {
            this._destroyValues();
        } catch (error) {
            this.#reportTeardownError(error);
        }
        // ARC-6: a closed context must not stay reachable through the
        // environment — later config:refresh events must not write into it.
        try {
            this.unsubscribeRefresh();
        } catch (error) {
            this.#reportTeardownError(error);
        }
        if (this.parent && likeApplicationContext(this.parent)) {
            try {
                this.parent.removeChild(this);
            } catch (error) {
                this.#reportTeardownError(error);
            }
        }

        defineProperty(this, 'destroyed', {
            value: true,
            configurable: true,
            enumerable: false,
            writable: false,
        });
        defineProperty(this, 'destroyedTimestamp', {
            value: Date.now(),
            configurable: true,
            enumerable: false,
            writable: false,
        });

        this.#isActive = false;
        try {
            this.emit('context:destroy', this);
        } catch (error) {
            this.#reportTeardownError(error);
        }

        for (const eventType of this.eventTypes()) {
            const listeners = this.listeners(eventType);
            for (const listener of listeners) {
                this.off(eventType, listener);
            }
        }
    }

    /**
     * Reports a teardown failure and swallows it so close() can continue.
     * Teardown is best-effort by contract: every step must run.
     *
     * @param error - The error thrown by a teardown listener or hook.
     */
    #reportTeardownError(error: unknown): void {
        logger.error(`[ndigo-context] error during teardown of "${this.name}"; teardown continues`, toError(error));
    }

    /**
     * Releases this context's resources.
     */
    destroy(): void {
        this.close();
    }

    /**
     * The `using` twin of `close()`: `using ctx = ...` releases the context at
     * scope exit. Identical to `close()` — terminal, idempotent, synchronous.
     */
    [Symbol.dispose](): void {
        this.close();
    }

    /**
     * Initializes the context lifecycle if it is not already active.
     */
    refresh(): void {
        if (this.#isActive) {
            return;
        }

        this.emit('context:preparing', this);

        this._prepareFactory();
        this._postProcessFactory();
        this._invokeRegistryProcessors();
        this._finishFactoryInitialization();
        this._onRefresh();
        this._applyLoggingConfig();

        if (!this.#lifecycleCoordinator) {
            this.#lifecycleCoordinator = new DefaultLifecycleCoordinator();
        }

        this.#lifecycleCoordinator.onRefresh(this);
        this.#isActive = true;
        this.emit('context:refresh', this);
    }

    /**
     * Destroys managed values in reverse creation order — teardown mirrors
     * construction, so dependents release before the dependencies they
     * resolved.
     */
    protected _destroyValues(): void {
        const names: Set<string> = new Set();

        for (const key of ownKeys(this)) {
            if (typeof key !== 'string') {
                continue;
            }

            if (key.startsWith('$')) {
                // Constructor-registered entries (`$name` holds the constructor);
                // destroyValue resolves the instance from the scope.
                names.add(key.slice(1));
            } else if (this.hasInstance(key)) {
                // Plain-instance entries (`@entry` results and `setValue`
                // values). Every managed value is released — processors may
                // attach to a value with no release method. Container
                // references (`root` may point at an ancestor context) never
                // qualify. The structural guard keeps this layer independent
                // of the concrete context class.
                const value = this[key];
                if (!likeApplicationContext(value)) {
                    names.add(key);
                }
            }
        }

        for (const name of this._destructionOrder(names)) {
            if (!name) continue;
            // One entry's destroy failure must not strand the rest of
            // the managed values — isolate and report each.
            try {
                this.destroyValue(name);
            } catch (error) {
                this.#reportTeardownError(error);
            }
        }
    }

    /** Hook invoked on refresh. */
    protected _onRefresh(): void {}
}
