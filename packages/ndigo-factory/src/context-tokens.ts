/**
 * Type-safe registry keys with compile-time value types.
 */
import { Equatable, Serializable } from '@ndigo/core';

/**
 * A type-safe key used for value registration and retrieval in a `Registry`.
 *
 * At runtime, `description` is used as the backing string key.
 * The generic parameter `T` provides compile-time type association.
 * @typeParam _T - The type of the value associated with this token.
 *
 * @example
 * ```ts
 * import { ContextToken, DefaultFactory } from '@ndigo/factory';
 *
 * const greeting = new ContextToken<string>('greeting');
 * const factory = new DefaultFactory();
 *
 * factory.setValue(greeting, 'hello');
 * console.log(factory.getValue(greeting)); // 'hello'
 * ```
 */
export class ContextToken<_T> implements Equatable<ContextToken<_T>>, Serializable {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "ContextToken".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object ContextToken]"
     */
    get [Symbol.toStringTag](): string {
        return 'ContextToken';
    }

    /**
     * A descriptive string for the token, used as the backing key at runtime.
     */
    readonly description: string;

    /**
     * Optional semver range for the registered value, e.g. `'^1.0.0'`.
     * When set, the factory checks the resolved entry's version against this range
     * and warns on mismatch.
     */
    readonly requiredVersion?: string;

    /**
     * Creates a new ContextToken.
     * @param description - A descriptive string for the token.
     * @param options - Optional configuration including `requiredVersion`.
     */
    constructor(description: string, options?: { requiredVersion?: string }) {
        this.description = description;
        this.requiredVersion = options?.requiredVersion;
    }

    /**
     * Returns a string representation of the ContextToken.
     * @returns A string in the format `ContextToken(description)`.
     */
    toString(): string {
        return `ContextToken(${this.description})`;
    }

    /**
     * Compares this token with another by description and required version.
     *
     * @param value - The value to compare.
     * @returns `true` when both tokens share the same description and required version.
     */
    equals(value: unknown): boolean {
        return (
            value instanceof ContextToken &&
            value.description === this.description &&
            value.requiredVersion === this.requiredVersion
        );
    }
}

/**
 * Determines whether or not the `value` is a {@link ContextToken}.
 * @param value - The value to be tested.
 * @returns Whether or not the `value` provided is a {@link ContextToken}.
 */
export const isContextToken = (value: unknown): value is ContextToken<unknown> => value instanceof ContextToken;
