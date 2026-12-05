/**
 * Parsing dotted/bracketed keypaths into ordered path tokens.
 *
 * `KeypathConverter` converts between a keypath string and its ordered token
 * list; callers read and write the tokens through `getPath`/`setPath`. The
 * accepted grammar is deliberately narrow — every form has a caller:
 *
 * ```text
 * keypath    := segment ('.' segment | '[' index ']' | '[' quoted ']')*
 * segment    := identifier
 * identifier := [A-Za-z_$][A-Za-z0-9_$]*
 * index      := digit+                    (a non-negative safe integer)
 * quoted     := '"' [^"]* '"' | "'" [^']* "'"
 * ```
 *
 * - `user.address.city` — dotted segments; `$` and `_` may start a segment.
 * - `items[0].title` — array indices, reached from CLI keys
 *   (`--items[0]=a`), property sources (`items[0].title`), data-bound body
 *   keys (`address[0].street`), and view templates (`{{items[0].title}}`).
 * - `user["first-name"]` — a quoted key is the literal escape for a segment
 *   that is not an identifier (data binding targets arbitrary property
 *   names). Quotes have no escape sequences; a key containing its quote
 *   character cannot be expressed.
 *
 * The whole input must match. Trailing text (`user-name`, `a[1x]`) returns
 * `null` rather than a silently truncated prefix, and bare bracket keys
 * (`a[k]`) are not keypaths — a key that is not a keypath stays literal at
 * the call sites that accept literal keys.
 *
 * @example
 * ```ts
 * const converter = new KeypathConverter();
 * converter.convert('user.address[0].city'); // ['user', 'address', 0, 'city']
 * ```
 */
import type { Converter } from './converter.js';

/** A token in a parsed keypath — either a string property name or a numeric array index. *
 * @example
 * ```ts
 * const tokens: KeypathToken[] = ['user', 0, 'name'];
 * ```
 */
export type KeypathToken = string | number;

function isIdentStart(ch: string): boolean {
    return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_' || ch === '$';
}

function isIdentPart(ch: string): boolean {
    return isIdentStart(ch) || (ch >= '0' && ch <= '9');
}

/**
 * Parses a dotted and bracketed property-access expression into an ordered array of path tokens.
 *
 * Returns `null` for invalid input — callers treat an unparseable keypath as "no match"
 * rather than an error condition. Validation covers the entire input: a valid
 * prefix followed by anything else is invalid.
 *
 * @param input - A keypath string such as `user.address.street` or `items[0].name`.
 * @returns An array of {@link KeypathToken} values, or `null` if the input is not a valid keypath.
 *
 * @example
 * ```ts
 * import { KeypathConverter } from '@ndigo/core';
 *
 * const converter = new KeypathConverter();
 *
 * console.log(converter.convert('user.name'));       // ['user', 'name']
 * console.log(converter.convert('items[0].title'));  // ['items', 0, 'title']
 * console.log(converter.convert('user-name'));       // null — not a keypath
 * ```
 */
export class KeypathConverter implements Converter<string, KeypathToken[] | null> {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "KeypathConverter".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object KeypathConverter]"
     */
    get [Symbol.toStringTag](): string {
        return 'KeypathConverter';
    }

    /** Parses a keypath string into path tokens. @param input - The keypath string. @returns The path tokens, or `null` when invalid. */
    convert(input: string): KeypathToken[] | null {
        const len = input.length;
        if (len === 0) return null;

        const tokens: KeypathToken[] = [];
        let i = 0;

        const readIdentifier = (): string | null => {
            if (i >= len || !isIdentStart(input[i])) return null;
            const start = i++;
            while (i < len && isIdentPart(input[i])) i++;
            return input.slice(start, i);
        };

        const first = readIdentifier();
        if (first === null) return null;
        tokens.push(first);

        while (i < len) {
            const ch = input[i];
            if (ch === '.') {
                i++; // skip '.'
                const segment = readIdentifier();
                if (segment === null) return null;
                tokens.push(segment);
                continue;
            }
            if (ch === '[') {
                i++; // skip '['
                if (i >= len) return null;
                const quote = input[i];
                if (quote === '"' || quote === "'") {
                    i++; // skip opening quote
                    const start = i;
                    while (i < len && input[i] !== quote) i++;
                    if (i >= len) return null; // unterminated quoted key
                    tokens.push(input.slice(start, i));
                    i++; // skip closing quote
                    if (i >= len || input[i] !== ']') return null;
                    i++; // skip ']'
                    continue;
                }
                const start = i;
                while (i < len && input[i] >= '0' && input[i] <= '9') i++;
                if (i === start || i >= len || input[i] !== ']') return null;
                const index = Number(input.slice(start, i));
                if (!Number.isSafeInteger(index)) return null;
                tokens.push(index);
                i++; // skip ']'
                continue;
            }
            // The whole input must be a keypath — trailing text is invalid, not a
            // truncated prefix (a literal key such as `user-name` is not a keypath).
            return null;
        }

        return tokens;
    }
}
