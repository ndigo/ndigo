/**
 * RFC 6265-style cookie parsing for `NodeRequest.cookies`.
 */
/** Default cap on parsed cookie entries per request. */
export const DEFAULT_MAX_COOKIES = 50;

/** Default cap on a single cookie value's byte length. */
export const DEFAULT_MAX_COOKIE_VALUE_BYTES = 4_096;

/**
 * Limits applied while parsing a `Cookie` header: how many cookies are kept
 * (`maxCookies`) and how long a single value may be (`maxValueBytes`). Values
 * beyond either bound are rejected rather than truncated.
 *
 * @example
 * ```ts
 * const value = {} as CookieParseOptions;
 * ```
 */
export interface CookieParseOptions {
    /** Maximum number of cookies parsed per request (default 50). */
    maxCookies?: number;
    /** Maximum byte length of any single cookie value (default 4096). */
    maxValueBytes?: number;
}

/**
 * Reports whether a raw `Cookie` header presents `name` more than once.
 *
 * `parseCookies` deliberately keeps the **first** occurrence (RFC 6265 §5.3
 * ordering), which is safe for ordinary cookies but lets an attacker shadow a
 * security cookie by planting a look-alike ahead of it (cookie tossing from a
 * sibling subdomain, or a non-`Secure` HTTP-planted twin). Security-conscious
 * readers MUST fail closed on duplicates — treat the request as carrying no
 * such cookie — rather than trust the first or last value; this helper exposes
 * that signal. Multiple header lines (a `string[]`) are counted as one header.
 *
 * @param header - The raw `Cookie` header value(s), or `undefined`.
 * @param name - The exact cookie name to count.
 * @returns `true` when `name` appears two or more times.
 *
 * @example
 * ```ts
 * hasDuplicateCookie();
 * ```
 */
export function hasDuplicateCookie(header: string | readonly string[] | undefined, name: string): boolean {
    if (header === undefined) return false;
    const lines = typeof header === 'string' ? [header] : header;
    let count = 0;
    for (const line of lines) {
        // Split on both `;` (cookie separator) and `,` (Node's duplicate-header
        // join); neither may appear inside a valid cookie value, so this only
        // ever over-detects — which is the fail-closed direction.
        for (const part of line.split(/[;,]/)) {
            const separator = part.indexOf('=');
            if (separator <= 0) continue;
            if (part.slice(0, separator).trim() === name && ++count > 1) return true;
        }
    }
    return false;
}

/**
 * Parses a raw `Cookie` header value into a name→value record.
 * Duplicated names keep the **first** occurrence (RFC 6265 §5.3 ordering);
 * malformed entries (no `=`, empty name) are skipped.
 *
 * The record is null-prototype, so `__proto__` is an ordinary cookie name.
 *
 * @throws when the entry or value limits are exceeded.
 * @param header - The raw `Cookie` header.
 * @param options - Parsing limits.
 * @returns The parsed cookie record.
 *
 * @example
 * ```ts
 * parseCookies();
 * ```
 */
export function parseCookies(header: string | undefined, options: CookieParseOptions = {}): Record<string, string> {
    // Null-prototype: `__proto__` is stored as an ordinary cookie name
    // instead of being dropped by the prototype setter.
    const cookies = Object.create(null) as Record<string, string>;
    if (!header || header.length === 0) return cookies;
    const maxCookies = options.maxCookies ?? DEFAULT_MAX_COOKIES;
    const maxValueBytes = options.maxValueBytes ?? DEFAULT_MAX_COOKIE_VALUE_BYTES;

    let count = 0;
    let start = 0;
    const length = header.length;

    // Single pass over the header: no split array, one slice per name/value.
    while (start <= length) {
        let end = header.indexOf(';', start);
        if (end === -1) end = length;

        const separator = header.indexOf('=', start);
        if (separator !== -1 && separator < end) {
            const name = header.slice(start, separator).trim();
            const value = header.slice(separator + 1, end).trim();

            if (name.length > 0) {
                if (count >= maxCookies) {
                    throw new RangeError(`Cookie header exceeds ${maxCookies} entries`);
                }
                if (Buffer.byteLength(value, 'utf-8') > maxValueBytes) {
                    throw new RangeError(`Cookie value exceeds ${maxValueBytes} bytes`);
                }
                if (!Object.hasOwn(cookies, name)) {
                    cookies[name] = value;
                    count++;
                }
            }
        }

        start = end + 1;
    }
    return cookies;
}
