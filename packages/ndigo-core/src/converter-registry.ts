/**
 * Converter registry: maps source/target type pairs to converter instances.
 */

// ---------------------------------------------------------------------------
// ConverterRegistry — Maps (sourceType, targetType) pairs to converters
// ---------------------------------------------------------------------------

/** Internal entry stored in the converter map. */
interface ConverterEntry {
    sourceType: unknown;
    targetType: unknown;
    converter: unknown;
}

/**
 * The `Date` constructor as it existed when this module loaded. Fake timers
 * (Vitest's `ClockDate`, Sinon's fake `Date`) replace the global `Date` with a
 * subclass; normalizing both to one stable key keeps built-in Date conversion
 * working when globals are swapped.
 */
const NativeDate = Date;

/** Canonical key for Date-family constructors (real or fake-timer swapped). */
const DATE_TYPE_KEY = Symbol('ndigo:converter:Date');

/**
 * Whether a type key is the `Date` constructor or a fake-timer replacement for
 * it. Unrelated constructors that merely share a name stay distinct (they key
 * by identity).
 */
function isDateConstructorLike(value: unknown): boolean {
    if (typeof value !== 'function') {
        return false;
    }
    if (value === Date || value === NativeDate) {
        return true;
    }
    const candidate = value as { isFake?: unknown; name?: unknown; prototype?: unknown };
    if (candidate.isFake === true) {
        return true;
    }
    // Vitest/Sinon fake timers define `ClockDate extends Date` (and normally
    // set `isFake = true`, which the branch above covers).
    return (
        typeof candidate.name === 'string' &&
        candidate.name === 'ClockDate' &&
        typeof candidate.prototype === 'object' &&
        candidate.prototype !== null &&
        NativeDate.prototype.isPrototypeOf(candidate.prototype)
    );
}

/**
 * Normalizes a source/target type key: Date-family constructors collapse onto
 * one canonical key, every other value keys by identity (SameValueZero).
 */
function typeKey(type: unknown): unknown {
    return isDateConstructorLike(type) ? DATE_TYPE_KEY : type;
}

/**
 * A registry that maps source/target type pairs to converter instances.
 *
 * Converters are looked up by the runtime identity of their source and target
 * types (e.g., `String`, `Date`) — never by constructor name, so distinct
 * constructors sharing a name cannot collide. Date-family constructors
 * (including fake-timer replacements of the global `Date`) normalize to one
 * canonical key so built-in date conversion survives `vi.useFakeTimers()`.
 *
 * @example
 * ```ts
 * import { ConverterRegistry, NumberConverter } from '@ndigo/core';
 *
 * const registry = new ConverterRegistry();
 * registry.register(new NumberConverter(), String, Number);
 *
 * console.log(registry.hasConverter(String, Number));               // true
 * console.log(registry.getConverter(String, Number)?.convert('42')); // 42
 * ```
 */
export class ConverterRegistry {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "ConverterRegistry".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object ConverterRegistry]"
     */
    get [Symbol.toStringTag](): string {
        return 'ConverterRegistry';
    }

    /** source key → (target key → entry), all keys resolved via {@link typeKey}. */
    readonly #entries = new Map<unknown, Map<unknown, ConverterEntry>>();

    /**
     * Registers a converter for the given source/target type pair.
     * @param converter - The converter instance (must have a `convert` method).
     * @param sourceType - Runtime identity of the source type (e.g., `String`, `Date`).
     * @param targetType - Runtime identity of the target type (e.g., `UUID`, `Number`).
     */
    register(converter: unknown, sourceType: unknown, targetType: unknown): void {
        const sourceKey = typeKey(sourceType);
        const targetKey = typeKey(targetType);
        let targets = this.#entries.get(sourceKey);
        if (targets === undefined) {
            targets = new Map<unknown, ConverterEntry>();
            this.#entries.set(sourceKey, targets);
        }
        targets.set(targetKey, { sourceType, targetType, converter });
    }

    /**
     * Retrieves the converter for a given source/target type pair.
     * @param sourceType - Runtime identity of the source type.
     * @param targetType - Runtime identity of the target type.
     * @returns The converter instance, or `undefined` if none is registered.
     */
    // oxlint-disable-next-line typescript/no-explicit-any -- callers (ndigo-platform-node/web) call `.convert(value)` on the result without narrowing; `unknown` would break those call sites.
    getConverter(sourceType: unknown, targetType: unknown): any | undefined {
        return this.#entries.get(typeKey(sourceType))?.get(typeKey(targetType))?.converter;
    }

    /**
     * Checks whether a converter exists for the given source/target type pair.
     * @param sourceType - Runtime identity of the source type.
     * @param targetType - Runtime identity of the target type.
     * @returns `true` if a converter is registered.
     */
    hasConverter(sourceType: unknown, targetType: unknown): boolean {
        return this.#entries.get(typeKey(sourceType))?.has(typeKey(targetType)) ?? false;
    }

    /**
     * Removes the converter for the given source/target type pair.
     * @param sourceType - Runtime identity of the source type.
     * @param targetType - Runtime identity of the target type.
     */
    unregister(sourceType: unknown, targetType: unknown): void {
        const sourceKey = typeKey(sourceType);
        const targets = this.#entries.get(sourceKey);
        if (targets === undefined) {
            return;
        }
        targets.delete(typeKey(targetType));
        if (targets.size === 0) {
            this.#entries.delete(sourceKey);
        }
    }

    /**
     * Returns all registered converters as an array of entries.
     */
    getAll(): Array<{ sourceType: unknown; targetType: unknown; converter: unknown }> {
        const all: ConverterEntry[] = [];
        for (const targets of this.#entries.values()) {
            for (const entry of targets.values()) {
                all.push(entry);
            }
        }
        return all;
    }

    /**
     * Clears all registered converters.
     */
    clear(): void {
        this.#entries.clear();
    }
}
