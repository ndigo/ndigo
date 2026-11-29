/**
 * Set-Cookie specific {@link HTTPHeader} category:
 * the write-side value formatter. The read side (`Cookie` parsing) lives
 * in `@ndigo/platform-node` (`parseCookies`); this module owns the
 * `Set-Cookie` value shape: `name=value` plus attributes, `; `-joined per
 * RFC 6265 §4.1.
 */
import { HTTPHeader } from './http-header';

/**
 * Set-Cookie header category: value construction on the constant itself.
 *
 * @example
 * ```ts
 * import { SetCookieHeader } from '@ndigo/http';
 *
 * const header = new SetCookieHeader('Set-Cookie');
 * const value = header.buildValue('session', 'tok', ['HttpOnly', 'SameSite=Lax', 'Path=/']);
 *
 * console.log(value); // 'session=tok; HttpOnly; SameSite=Lax; Path=/'
 * ```
 */
export class SetCookieHeader extends HTTPHeader {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "SetCookieHeader".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object SetCookieHeader]"
     */
    get [Symbol.toStringTag](): string {
        return 'SetCookieHeader';
    }

    /**
     * Builds a `Set-Cookie` value: `name=value` plus optional attributes,
     * `; `-joined. Attribute strings are inserted verbatim (e.g.
     * `'Max-Age=0'`, `'Expires=Thu, 01 Jan 1970 00:00:00 GMT'`).
     *
     * @param name - The cookie name.
     * @param value - The cookie value.
     * @param attributes - Optional cookie attributes (default none).
     */
    buildValue(name: string, value: string, attributes: readonly string[] = []): string {
        return [`${name}=${value}`, ...attributes].join('; ');
    }
}
