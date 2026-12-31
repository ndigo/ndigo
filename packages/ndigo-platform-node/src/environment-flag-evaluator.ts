/**
 * The default `FLAG_EVALUATOR` entry: a
 * `PropertyFlagProvider` whose property reader resolves the
 * **application environment at read time**.
 *
 * The container injects the application context (`ApplicationContextAware`)
 * into this entry value at creation; the reader stays lazy (per
 * evaluation), so entry-creation ordering can never capture a stale or
 * undefined environment. `environment.refresh()` therefore flips
 * flags live through the read-through provider — no cache, no restart.
 */
import { AsApplicationContextAware, type ApplicationContext } from '@ndigo/context';
import { Null } from '@ndigo/core';
import {
    PropertyFlagProvider,
    type FlagEvaluation,
    type FlagEvaluationContext,
    type FlagEvaluator,
    type FlagValue,
} from '@ndigo/flags';

/**
 * Environment-backed flag evaluator: flags resolve from `feature.*`
 * properties (default provider namespace), read immediately.
 *
 * @example
 * ```ts
 * import { GenericApplicationContext } from '@ndigo/context';
 * import { NodeEnvironment } from '@ndigo/platform-node';
 * import { EnvironmentFlagEvaluator } from '@ndigo/platform-node';
 *
 * const context = new GenericApplicationContext('flags');
 * context.setEnvironment(new NodeEnvironment([{ 'feature.checkout': true }]));
 * const evaluator = new EnvironmentFlagEvaluator();
 * evaluator.setApplicationContext(context);
 *
 * console.log((await evaluator.evaluate('checkout', false)).value); // true
 * ```
 */
export class EnvironmentFlagEvaluator extends AsApplicationContextAware(Null) implements FlagEvaluator {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "EnvironmentFlagEvaluator".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object EnvironmentFlagEvaluator]"
     */
    get [Symbol.toStringTag](): string {
        return 'EnvironmentFlagEvaluator';
    }

    /** The owning application context (container-injected). */
    readonly applicationContext!: ApplicationContext;

    /** Backend identifier — `'property'` (the local provider's kind). */
    get kind(): string {
        return this.#provider.kind;
    }

    readonly #provider: PropertyFlagProvider;

    constructor() {
        super();
        this.#provider = new PropertyFlagProvider({
            // `this.applicationContext` is read per evaluation, after the
            // container injection lands — never captured at construction.
            getProperty: (key) => this.applicationContext?.environment?.getProperty(key),
        });
    }

    /**
     * Evaluates a boolean flag (the common case): the result widens to
     * `boolean`, so a literal default does not poison comparisons.
     *
     * @param flag - The flag key.
     * @param defaultValue - The value returned when the flag is absent or fails.
     * @param ctx - Optional evaluation context.
     * @returns The boolean evaluation.
     */
    evaluate(flag: string, defaultValue?: boolean, ctx?: FlagEvaluationContext): Promise<FlagEvaluation<boolean>>;

    /**
     * Evaluates `flag` against the current environment state. Never
     * throws: an absent provider environment or a failing read resolves
     * as `ERROR`/`DEFAULT` with the supplied default.
     *
     * @param flag - The flag key.
     * @param defaultValue - The value returned when the flag is absent or fails.
     * @param ctx - Optional evaluation context.
     * @returns The evaluation result.
     */
    evaluate<T extends FlagValue>(
        flag: string,
        defaultValue: T,
        ctx?: FlagEvaluationContext
    ): Promise<FlagEvaluation<T>>;

    /**
     * Implements both evaluation overloads against the environment provider.
     *
     * @param flag - The flag key.
     * @param defaultValue - The value returned when the flag is absent or fails.
     * @param ctx - Optional evaluation context.
     * @returns The evaluation result.
     */
    async evaluate<T extends FlagValue>(
        flag: string,
        defaultValue: T,
        ctx?: FlagEvaluationContext
    ): Promise<FlagEvaluation<T>> {
        return this.#provider.evaluate(flag, defaultValue, ctx);
    }
}
