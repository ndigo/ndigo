/**
 * Conversion of wildcard patterns into regular-expression sources.
 */
import type { Converter } from './converter.js';

/**
 * Parses a wildcard pattern into a bounded regular-expression source string.
 *
 * Any string is a valid wildcard pattern — `*` matches any sequence of characters.
 * This converter always succeeds.
 *
 * @param pattern - Wildcard pattern where `*` matches any sequence of characters.
 * @returns A regular-expression source string anchored with `^` and `$`.
 *
 * @example
 * ```ts
 * import { WildcardConverter } from '@ndigo/core';
 *
 * const converter = new WildcardConverter();
 *
 * console.log(converter.convert('foo*bar')); // '^foo.*?bar$'
 * console.log(converter.convert('a.b'));     // '^a\\.b$'
 * ```
 */
export class WildcardConverter implements Converter<string, string> {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "WildcardConverter".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object WildcardConverter]"
     */
    get [Symbol.toStringTag](): string {
        return 'WildcardConverter';
    }

    /** Converts a wildcard pattern into a regex source string. @param pattern - The wildcard pattern. @returns The regex source string. */
    convert(pattern: string): string {
        // Every regex metacharacter is escaped so a wildcard pattern matches
        // literally except for `*`, which becomes the wildcard group `.*?`.
        // Without this, patterns such as `a.b`, `a+b` or `[x]` would be
        // interpreted as regular-expression syntax.
        return `^${pattern.replace(/[.*+?^${}()|[\]\\]/g, (match) => (match === '*' ? '.*?' : `\\${match}`))}$`;
    }
}
