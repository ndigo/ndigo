/**
 * The property-backed local flag provider: reads flag state
 * from the environment property sources — flag `name` resolves
 * `feature.<name>` by default — and is **read-through**, so an
 * `environment.refresh()` makes flag changes visible immediately
 * with no cache to invalidate.
 */
import { getErrorMessage } from '@ndigo/util';
import {
    type FlagEvaluation,
    type FlagEvaluationContext,
    type FlagEvaluator,
    type FlagValue,
    validateFlagKey,
} from './flag-evaluator';

/**
 * The property reader the provider evaluates against. The environment
 * satisfies this shape structurally (`getProperty(key)`), so the leaf
 * package never depends on `@ndigo/context`.
 *
 * @example
 * ```ts
 * type _Alias = FlagPropertyReader;
 * ```
 */
export type FlagPropertyReader = {
    getProperty(key: string): unknown;
};

/**
 * Options for {@link PropertyFlagProvider}.
 *
 * @example
 * ```ts
 * const value = {} as PropertyFlagProviderInit;
 * ```
 */
export interface PropertyFlagProviderInit {
    /** The property reader (typically a `ConfigurableEnvironment`). */
    getProperty: FlagPropertyReader['getProperty'];
    /**
     * Property namespace flags resolve under — default `'feature'`, so
     * flag `checkout` reads `feature.checkout`.
     */
    namespace?: string;
}

/**
 * Stable bucket for percentage rollouts: FNV-1a (32-bit) over
 * `<flag>\u0000<targetingKey>` → a value in [0, 1).
 *
 * Deterministic across processes and calls — a target is always in or
 * out of a percentage — without any shared state. The algorithm is
 * intentionally local: a vendor/flagd bridge brings its own
 * bucketing and its own flag configuration, so no coherence coupling
 * exists.
 */
const FNV_OFFSET_BASIS = 2166136261;
const FNV_PRIME = 16777619;

/**
 * Maps a flag name and targeting key to a stable bucket in `[0, 1)` by hashing
 * them together (FNV-1a), so percentage rollouts are deterministic per target
 * and independent of iteration order or process restarts.
 *
 * @param flag - The flag name being rolled out.
 * @param targetingKey - The stable identity the rollout is bucketed by.
 * @returns A deterministic value in `[0, 1)`.
 *
 * @example
 * ```ts
 * const bucket = stableBucket('checkout.newFlow', 'user-42');
 * const enabled = bucket < 0.25; // 25% rollout
 * ```
 */
export function stableBucket(flag: string, targetingKey: string): number {
    const input = `${flag}\u0000${targetingKey}`;
    let hash = FNV_OFFSET_BASIS;
    const length = input.length;
    for (let index = 0; index < length; index++) {
        // JS bitwise ops coerce through SIGNED int32 — `hash ^ char` alone
        // would flip the 0x81… offset negative and poison every product.
        // `Math.imul` keeps the low 32 bits of the product; `>>> 0`
        // reinterprets them unsigned: the canonical FNV-1a-in-JS recipe.
        hash = Math.imul(hash ^ (input.codePointAt(index) as number), FNV_PRIME) >>> 0;
    }
    return hash / 0x100000000;
}

/**
 * Converts a raw property value to the requested flag type.
 *
 * @param value - The raw property value.
 * @param target - The requested type ('boolean' | 'number' | 'string' | 'object').
 * @returns The typed value, or the reason/errorCode when it cannot convert.
 */
function convertTo(
    value: unknown,
    defaultValue: FlagValue
): { value: FlagValue; errorCode?: 'TYPE_MISMATCH' | 'PARSE_ERROR' } {
    if (typeof defaultValue === 'boolean') {
        // Property-condition truthiness mirrors conditional.ts's
        // `propertyActive`: truthy or the literal string 'true'.
        if (
            value === true ||
            value === 'true' ||
            (value !== false &&
                value !== 'false' &&
                value !== '' &&
                value !== 0 &&
                value !== null &&
                value !== undefined &&
                Boolean(value))
        ) {
            return { value: true };
        }
        return { value: false };
    }

    if (typeof defaultValue === 'number') {
        if (typeof value === 'number' && Number.isFinite(value)) {
            return { value };
        }
        if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
            return { value: Number(value) };
        }
        return { value: defaultValue, errorCode: 'TYPE_MISMATCH' };
    }

    if (typeof defaultValue === 'string') {
        if (typeof value === 'string') {
            return { value };
        }
        return { value: defaultValue, errorCode: 'TYPE_MISMATCH' };
    }

    // Structure: JSON-like values pass through; JSON strings parse.
    if (value !== null && typeof value === 'object') {
        return { value: value as Record<string, unknown> | unknown[] };
    }
    if (typeof value === 'string') {
        try {
            const parsed: unknown = JSON.parse(value);
            if (parsed !== null && typeof parsed === 'object') {
                return { value: parsed as Record<string, unknown> | unknown[] };
            }
        } catch {
            // fall through to PARSE_ERROR
        }
        return { value: defaultValue, errorCode: 'PARSE_ERROR' };
    }
    return { value: defaultValue, errorCode: 'TYPE_MISMATCH' };
}

/**
 * The local, zero-config flag provider: `feature.<flag>` properties drive
 * evaluations, read live on every call.
 *
 * Semantics:
 * - missing property → `DEFAULT` with the caller's default value;
 * - boolean: truthy / `'true'` → `STATIC` true; `'false'`, `0`, `''`,
 *   `null` → `DISABLED` false;
 * - percentage rollouts: `<namespace>.rollout.<flag>` in [0, 1] gates an
 *   enabled flag per `evaluationContext.targetingKey` (`SPLIT` buckets).
 * - number/string: pass through when the type matches, else
 *   `TYPE_MISMATCH` + default;
 * - object: JSON values and JSON-parsable strings pass through, else
 *   `PARSE_ERROR` + default.
 *
 * @example
 * ```ts
 * import { PropertyFlagProvider } from '@ndigo/flags';
 *
 * const values = new Map<string, unknown>([['feature.checkout', true]]);
 * const provider = new PropertyFlagProvider({ getProperty: (key) => values.get(key) });
 *
 * const result = await provider.evaluate('checkout', false);
 * console.log(result.value); // true
 * console.log(result.reason); // 'STATIC'
 * ```
 */
export class PropertyFlagProvider implements FlagEvaluator {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "PropertyFlagProvider".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object PropertyFlagProvider]"
     */
    get [Symbol.toStringTag](): string {
        return 'PropertyFlagProvider';
    }

    /**
     * Backend identifier.
     */
    readonly kind = 'property';
    #getProperty: FlagPropertyReader['getProperty'];
    #namespace: string;

    /**
     * @param init - The reader and optional namespace.
     * @throws When the namespace is empty or malformed.
     *
     * @example
     * ```ts
     * const provider = new PropertyFlagProvider({ getProperty: (key) => env.getProperty(key) });
     * const result = await provider.evaluate('checkout.newFlow', false);
     * ```
     */
    constructor(init: PropertyFlagProviderInit) {
        const { getProperty, namespace = 'feature' } = init;
        if (typeof getProperty !== 'function') {
            throw new TypeError('PropertyFlagProvider: "getProperty" reader is required');
        }
        validateFlagKey(namespace, 'PropertyFlagProvider namespace');
        this.#getProperty = getProperty;
        this.#namespace = namespace;
    }

    /**
     * The property key a flag resolves to: `<namespace>.<flag>`.
     *
     * @param flag - The flag name.
     * @returns The fully qualified property key.
     */
    keyFor(flag: string): string {
        return `${this.#namespace}.${flag}`;
    }

    /**
     * Evaluates a boolean flag (the common case): the result widens to
     * `boolean`, so a literal default does not poison comparisons.
     *
     * @param flag - The flag name to evaluate.
     * @param defaultValue - The value returned when the flag is absent or fails.
     * @param ctx - Optional evaluation context supplying the targeting key.
     * @returns The boolean evaluation.
     */
    evaluate(flag: string, defaultValue?: boolean, ctx?: FlagEvaluationContext): Promise<FlagEvaluation<boolean>>;

    /**
     * Evaluates the flag against the current property state. Never
     * throws: a throwing reader resolves as `ERROR` + `${defaultValue}`.
     *
     * @param flag - The flag name to evaluate.
     * @param defaultValue - The value returned when the flag is absent or fails.
     * @param ctx - Optional evaluation context supplying the targeting key.
     * @returns The evaluated value plus the reason and any rollout metadata.
     */
    evaluate<T extends FlagValue>(
        flag: string,
        defaultValue: T,
        ctx?: FlagEvaluationContext
    ): Promise<FlagEvaluation<T>>;

    /**
     * Implements both evaluation overloads against the property reader.
     *
     * @param flag - The flag name to evaluate.
     * @param defaultValue - The value returned when the flag is absent or fails.
     * @param ctx - Optional evaluation context supplying the targeting key.
     * @returns The evaluated value plus the reason and any rollout metadata.
     */
    async evaluate<T extends FlagValue>(
        flag: string,
        defaultValue: T,
        ctx?: FlagEvaluationContext
    ): Promise<FlagEvaluation<T>> {
        validateFlagKey(flag, 'PropertyFlagProvider');
        const key = this.keyFor(flag);

        let value: unknown;
        try {
            value = this.#getProperty(key);
            if (value === undefined) {
                // The keypath grammar rejects `-`: retry with quoted segments
                // so kebab-case flag keys resolve like any other.
                const quoted = quoteKeypathSegments(key);
                if (quoted !== key) {
                    value = this.#getProperty(quoted);
                }
            }
        } catch (error) {
            return {
                value: defaultValue,
                reason: 'ERROR',
                errorCode: 'GENERAL',
                errorMessage: getErrorMessage(error),
            };
        }

        if (value === undefined || value === null) {
            return { value: defaultValue, reason: 'DEFAULT' };
        }

        const converted = convertTo(value, defaultValue);
        if (converted.errorCode) {
            return {
                value: converted.value as T,
                reason: 'ERROR',
                errorCode: converted.errorCode,
            };
        }

        if (typeof defaultValue === 'boolean') {
            if (converted.value === true) {
                // T is boolean on this path — rollout evaluation is
                // boolean-typed by construction.
                return (await this.#evaluateRollout(flag, ctx ?? undefined)) as FlagEvaluation<T>;
            }
            return { value: false as T, reason: 'DISABLED' };
        }
        return { value: converted.value as T, reason: 'STATIC' };
    }

    /**
     * Applies a percentage rollout to an enabled boolean flag.
     *
     * A rollout is declared per flag at `<namespace>.rollout.<flag>` as a
     * number in [0, 1] — the fraction of targeted traffic the flag enables.
     * The flag's own value stays the master switch: `feature.<flag>`
     * truthy AND inside the rollout → on; anywhere outside → off.
     *
     * Semantics:
     * - no rollout property (or an invalid one — non-number or outside
     *   [0, 1]) → the flag is `STATIC` true (no gating);
     * - `targetingKey` present → `SPLIT` by {@link stableBucket}:
     *   `bucket < rollout`;
     * - no `targetingKey` → `SPLIT` false — untargeted requests are
     *   excluded from experimental traffic (rollout 1 is the full-on
     *   exception: `true` for anyone, keyed or not).
     */
    async #evaluateRollout(flag: string, ctx: FlagEvaluationContext | undefined): Promise<FlagEvaluation<boolean>> {
        let rollout: unknown;
        try {
            rollout = this.#getProperty(`${this.#namespace}.rollout.${flag}`);
        } catch {
            return { value: true, reason: 'STATIC' };
        }
        if (!(typeof rollout === 'number') || !Number.isFinite(rollout) || rollout < 0 || rollout > 1) {
            return { value: true, reason: 'STATIC' };
        }
        const targetingKey = ctx?.targetingKey;
        if (typeof targetingKey !== 'string' || targetingKey === '') {
            return { value: rollout >= 1, reason: 'SPLIT' };
        }
        return { value: stableBucket(flag, targetingKey) < rollout, reason: 'SPLIT' };
    }
}

/**
 * Keypath identifier segment (the `KeypathConverter` grammar).
 */
const keypathSegmentPattern = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/**
 * Rewrites a dotted property key so non-identifier segments use the keypath
 * grammar's quoted escape: `feature.incident-digest` →
 * `feature["incident-digest"]`.
 *
 * Flag keys allow `-` (and `:`), which the keypath grammar rejects, so a
 * direct `getProperty` misses a value the environment actually holds for a
 * kebab-case flag.
 *
 * @param key - The dotted key.
 * @returns The quoted form, or the input when every segment is an identifier.
 */
function quoteKeypathSegments(key: string): string {
    const [head, ...rest] = key.split('.');
    if (head === undefined || !keypathSegmentPattern.test(head)) {
        return key;
    }
    return (
        head + rest.map((segment) => (keypathSegmentPattern.test(segment) ? `.${segment}` : `["${segment}"]`)).join('')
    );
}
