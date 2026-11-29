/**
 * Authorization specific {@link HTTPHeader} category:
 * credential-scheme extraction. Apps gate handlers by reading the
 * `Authorization` value (via `headerValue('authorization')` or a record)
 * and stripping the scheme; the constant owns that parsing once.
 */
import { HTTPHeader } from './http-header';

/**
 * Authorization header category: credential-scheme parsing on the constant
 * itself.
 *
 * @example
 * ```ts
 * import { AuthorizationHeader } from '@ndigo/http';
 *
 * const header = new AuthorizationHeader('Authorization');
 *
 * console.log(header.bearerToken('Bearer abc.123')); // 'abc.123'
 * console.log(header.bearerToken('Basic abc.123')); // undefined
 * console.log(header.bearerToken(null)); // undefined
 * ```
 */
export class AuthorizationHeader extends HTTPHeader {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "AuthorizationHeader".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object AuthorizationHeader]"
     */
    get [Symbol.toStringTag](): string {
        return 'AuthorizationHeader';
    }

    /**
     * Extracts the `Bearer`-scheme credential from an `Authorization`
     * value (scheme case-insensitive, surrounding whitespace tolerated).
     * `undefined` when the value is absent (`undefined`/`null` — header
     * resolvers bind `null` for a missing header), not bearer-shaped, or
     * carries no token; callers treat `undefined` as unauthenticated.
     *
     * @param authorization - The raw `Authorization` header value.
     */
    bearerToken(authorization: string | null | undefined): string | undefined {
        if (typeof authorization !== 'string') {
            return undefined;
        }
        const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
        return match === null ? undefined : match[1];
    }
}
