/**
 * Application-context environment: lazy creation and refresh subscription.
 *
 * This layer owns the context's environment and the wiring between the
 * environment's `config:refresh` event and the registered `refresh` scope.
 * Content providers live in `_context-content.ts`; the lifecycle that emits
 * teardown calls lives in `_context-lifecycle.ts`.
 */
import type { z } from 'zod';
import { RefreshScope } from '@ndigo/factory';
import { getLogger } from '@ndigo/log';
import { ConfigurableEnvironment, CONFIG_REFRESH_EVENT, Environment, StandardEnvironment } from './environment';
import { resolveSchemaConfig } from './schema-config';
import { AbstractContextContent } from './_context-content';

const logger = getLogger('ndigo-context:application-context');

/**
 * Base context layer that manages the environment and refresh wiring.
 */
export abstract class AbstractContextEnvironment extends AbstractContextContent {
    #environment: Environment | null;
    #refreshEnvironment: ConfigurableEnvironment | null = null;
    #refreshListener: (() => void) | null = null;
    #refreshFailHandler: ((error: Error) => void) | null = null;

    /**
     * Creates a new environment layer.
     *
     * @param name - The optional context name.
     */
    constructor(name?: string) {
        super(name);

        this.#environment = null;
    }

    /**
     * The lazily created environment for this context.
     */
    get environment(): Environment {
        if (!this.#environment) {
            this.#environment = this._createEnvironment();
            this.#wireRefreshScope(this.#environment as ConfigurableEnvironment);
        }
        return this.#environment;
    }

    /**
     * Schema-typed configuration read off the context environment.
     * @param prefix - The prefix.
     * @param schema - The schema.
     * @returns The value.
     */
    typedConfig<S extends z.ZodType>(prefix: string, schema: S): z.infer<S> | undefined {
        return resolveSchemaConfig(schema, prefix, this.environment);
    }

    /**
     * Replaces the environment used by this context.
     * @param environment - The environment.
     */
    setEnvironment(environment: ConfigurableEnvironment): void {
        this.unsubscribeRefresh();
        this.#environment = environment;
        this.#wireRefreshScope(environment);
    }

    /**
     * Wires the registered `refresh` scope's `clear()` to the environment's
     * `config:refresh` event: refresh-scoped entries re-create from
     * their factories when the environment refreshes. Re-subscribing on a new
     * environment detaches the previous subscription (listener identity
     * tracked).
     *
     * A fail-loud `'error'` handler is registered alongside the refresh
     * listener: the emitter re-dispatches listener exceptions as
     * `'error'` events, and with no handler those would vanish — a throwing
     * `@destroyable` teardown or rebind failure must reach the console, not
     * silently half-apply a refresh.
     */
    #wireRefreshScope(environment: ConfigurableEnvironment): void {
        const refreshScope = this.getScope('refresh');
        if (refreshScope instanceof RefreshScope) {
            this.#refreshListener = () => refreshScope.clear();
            this.#refreshFailHandler = (error: Error) => {
                logger.error(
                    `[ndigo-context] config:refresh listener failed (${this.name}): the refresh ` +
                        'may have half-applied — see the exception below.',
                    error
                );
            };
            environment.on(CONFIG_REFRESH_EVENT, this.#refreshListener);
            environment.on('error', this.#refreshFailHandler);
            this.#refreshEnvironment = environment;
        }
    }

    /**
     * Detaches the refresh listener and its fail-loud handler from the wired
     * environment: a closed context must not stay reachable through
     * the environment, and a later `refresh()` must not write into it.
     */
    unsubscribeRefresh(): void {
        if (this.#refreshEnvironment && this.#refreshListener) {
            this.#refreshEnvironment.off(CONFIG_REFRESH_EVENT, this.#refreshListener);
        }
        if (this.#refreshEnvironment && this.#refreshFailHandler) {
            this.#refreshEnvironment.off('error', this.#refreshFailHandler);
        }
        this.#refreshEnvironment = null;
        this.#refreshListener = null;
        this.#refreshFailHandler = null;
    }

    /** Creates the environment for this context. */
    protected _createEnvironment(): Environment {
        return new StandardEnvironment();
    }
}
