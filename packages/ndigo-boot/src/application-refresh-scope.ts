/**
 * Live rebinding for `@refreshScope` configuration classes on the application
 * environment's `config:refresh` event, including listener detachment.
 */
import { CONFIG_REFRESH_EVENT } from '@ndigo/context';
import type { ConfigurableApplicationContext, ConfigurableEnvironment } from '@ndigo/context';
import { likeDestroyable } from '@ndigo/factory';
import { getLogger } from '@ndigo/log';
import { resolveConfigurationProperties } from './configuration-properties';

const logger = getLogger('ndigo-boot:application');

/**
 * Derives the entry name from a class name (`ServerConfig` →
 * `serverConfig` — the repo's `@entry()` `serverConfig()` idiom).
 *
 * @param className - The class name to convert.
 * @returns The lower camelCase entry name.
 *
 * @example
 * ```ts
 * camelCaseName('ServerConfig'); // 'serverConfig'
 * ```
 */
export function camelCaseName(className: string): string {
    // Lowercase a leading run of uppercase letters, preserving the last
    // uppercase letter when it begins the next word (PascalCase boundary).
    // Handles acronym-prefixed names such as DBConfig -> dbConfig and
    // HTTPTransformer -> httpTransformer, not just single-letter prefixes.
    const match = /^([A-Z]+)([A-Z][a-z])/.exec(className);
    if (match) {
        return match[1].toLowerCase() + match[2] + className.slice(match[0].length);
    }
    return className.charAt(0).toLowerCase() + className.slice(1);
}

/**
 * Owns the environment listeners that rebind `@refreshScope` configuration
 * classes and the fail-loud handler for rebind errors.
 *
 * Rebinding is installed once for the active class set; closing the
 * application or the context detaches both listeners so neither stays
 * reachable through the environment.
 *
 * @example
 * ```ts
 * import { ApplicationRefreshScope } from '@ndigo/boot';
 *
 * const scope = new ApplicationRefreshScope();
 * scope.detach();
 * ```
 */
export class ApplicationRefreshScope {
    #environment: ConfigurableEnvironment | null = null;
    #listener: (() => void) | null = null;
    #failHandler: ((error: Error) => void) | null = null;

    /**
     * Installs the rebind listener for the given classes.
     *
     * @param environment - The prepared environment to listen on.
     * @param refreshScoped - Active `@configurationProperties` classes marked
     *   `@refreshScope`.
     * @param context - The refreshed context the new instances are stored in.
     */
    bind(
        environment: ConfigurableEnvironment,
        refreshScoped: Function[],
        context: ConfigurableApplicationContext
    ): void {
        this.detach();
        this.#environment = environment;
        // Fail-loud channel (ARC-1(b)): the emitter re-dispatches listener
        // exceptions as 'error' events; with NO handler they would vanish
        // (or worse, re-throw out of refresh() leaving the poll loop
        // responsible). Surface rebind failures to the console instead.
        this.#failHandler = (error: Error) => {
            logger.error(
                '[ndigo-boot] config:refresh rebind failure — the refresh may have half-applied ' +
                    '(ARC-1(c)): some classes rebound, others kept stale instances. ' +
                    'Correct the refresh source; the next refresh retries.',
                error
            );
        };
        this.#listener = () => {
            for (const source of refreshScoped) {
                const name = camelCaseName(source.name);
                // Per-class surfacing (ARC-1(c)): an IllegalStateError
                // mid-loop is rethrown so the emitter's fail-loud 'error'
                // channel reports it — it must not silently half-apply.
                // deliberately NO rollback: earlier classes in this pass
                // stay rebound (half-refresh caveat — the fail-loud
                // handler's message states it); the next refresh retries
                // the full set.
                const { instance } = resolveConfigurationProperties(source as new () => unknown, context);
                // The instance being replaced is torn down before
                // the new one is stored — a refresh must not leak the
                // previous @refreshScope instance (and its resources).
                const previous = context.hasValue(name) ? context.getValue(name) : undefined;
                if (previous && previous !== instance) {
                    this.#destroyInstance(previous);
                }
                context.setValue(name, instance);
            }
        };
        environment.on(CONFIG_REFRESH_EVENT, this.#listener);
        environment.on('error', this.#failHandler);
        // A closed context must not stay reachable through
        // the environment — detach the rebind listener when the CONTEXT
        // closes, not only when Application.close() is called.
        context.on('context:close', () => this.detach());
    }

    /**
     * Detaches the rebind listener and its fail-loud handler from the wired
     * environment: neither a closed application nor one whose
     * boot failed after the listeners were registered must stay reachable
     * through the environment — a later `refresh()` must not write into it.
     */
    detach(): void {
        if (this.#environment && this.#listener) {
            this.#environment.off(CONFIG_REFRESH_EVENT, this.#listener);
        }
        if (this.#environment && this.#failHandler) {
            this.#environment.off('error', this.#failHandler);
        }
        this.#environment = null;
        this.#listener = null;
        this.#failHandler = null;
    }

    /**
     * Tears down a `@refreshScope` instance being replaced by a rebind
     * when a `Destroyable` is destroyed. Plain configuration bags with
     * no release method are left untouched.
     *
     * @param value - The previous bound instance.
     */
    #destroyInstance(value: unknown): void {
        if (likeDestroyable(value)) {
            value.destroy();
        }
    }
}
