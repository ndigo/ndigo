/**
 * Generic `Set-Cookie` construction, the write side of the cookie parser.
 */
import { IllegalStateError } from '@ndigo/core';
import { HTTPHeaders } from '@ndigo/http';

/**
 * Options for {@link buildCookie}.
 *
 * @example
 * ```ts
 * const options: CookieOptions = { httpOnly: true, secure: true, maxAge: 3600 };
 * ```
 */
export interface CookieOptions {
    /** `Path` attribute. Defaults to `/`. */
    path?: string;
    /** `Domain` attribute. Omitted by default (host-only cookie). */
    domain?: string;
    /** `Max-Age` in seconds. */
    maxAge?: number;
    /** `Expires` attribute; a `Date` is serialized to UTC. */
    expires?: Date | string;
    /** Add `HttpOnly`. Default `false`. */
    httpOnly?: boolean;
    /** Add `Secure`. Default `false`; required for `__Host-` / `__Secure-` names and `SameSite=None`. */
    secure?: boolean;
    /** `SameSite` attribute. Defaults to `Lax`. */
    sameSite?: 'Strict' | 'Lax' | 'None';
    /** Add `Partitioned` (CHIPS). */
    partitioned?: boolean;
}

/** RFC 7230 token: the only valid cookie-name shape. */
const cookieNamePattern = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/**
 * Reports whether a value carries characters that would end the cookie value
 * early or inject another header line: controls, or any of `extra`.
 *
 * Scanned by code point instead of a control-character regex, which linters
 * reject as an accidental range.
 *
 * @param value - The attribute value to check.
 * @param extra - Additional separator characters to reject.
 * @returns Whether the value is unsafe.
 */
const hasUnsafeChars = (value: string, extra: string): boolean => {
    for (const char of value) {
        const code = char.codePointAt(0) ?? 0;
        if (code < 0x20 || code === 0x7f || extra.includes(char)) {
            return true;
        }
    }
    return false;
};

/**
 * Builds a `Set-Cookie` value: `name=value` plus the attributes in
 * {@link CookieOptions}, `; `-joined (RFC 6265 §4.1).
 *
 * The value is inserted verbatim; encode it first
 * (`encodeURIComponent`) when it carries `;`, `,`, control characters, or
 * non-ASCII text. Prefix rules are enforced rather than silently emitting a
 * cookie browsers discard: `__Host-` names need `Secure`, `Path=/`, and no
 * `Domain`; `__Secure-` names need `Secure`; `SameSite=None` needs `Secure`.
 *
 * @param name - The cookie name.
 * @param value - The cookie value.
 * @param options - Cookie attributes.
 * @returns The `Set-Cookie` value.
 * @throws When the name or value cannot be sent safely, or an attribute
 *   combination is invalid.
 *
 * @example
 * ```ts
 * import { buildCookie } from '@ndigo/platform-node';
 *
 * buildCookie('lang', 'fr', { maxAge: 3600 });
 * // 'lang=fr; Path=/; Max-Age=3600; SameSite=Lax'
 * buildCookie('theme', 'dark', { httpOnly: true, secure: true, sameSite: 'Strict' });
 * // 'theme=dark; Path=/; HttpOnly; Secure; SameSite=Strict'
 * ```
 */
export function buildCookie(name: string, value: string, options: CookieOptions = {}): string {
    const {
        path = '/',
        domain,
        maxAge,
        expires,
        httpOnly = false,
        secure = false,
        sameSite = 'Lax',
        partitioned,
    } = options;

    if (!cookieNamePattern.test(name)) {
        throw new IllegalStateError(`Invalid cookie name: "${name}"`);
    }
    if (hasUnsafeChars(value, ';,')) {
        throw new IllegalStateError(
            `Cookie "${name}" has an unsafe value (control characters, ';' or ','); encode it first, e.g. with encodeURIComponent.`
        );
    }
    if (name.startsWith('__Host-') && (!secure || path !== '/' || domain !== undefined)) {
        throw new IllegalStateError(
            `Cookie "${name}" carries the __Host- prefix, which requires the Secure attribute, Path=/ and no Domain.`
        );
    }
    if (name.startsWith('__Secure-') && !secure) {
        throw new IllegalStateError(
            `Cookie "${name}" carries the __Secure- prefix, which requires the Secure attribute.`
        );
    }
    if (sameSite === 'None' && !secure) {
        throw new IllegalStateError(`Cookie "${name}" uses SameSite=None, which browsers require to be Secure.`);
    }

    const attributes = [`Path=${path}`];
    if (domain !== undefined) attributes.push(`Domain=${domain}`);
    if (maxAge !== undefined) {
        if (!Number.isFinite(maxAge)) {
            throw new IllegalStateError(`Cookie "${name}" has a non-finite Max-Age: ${maxAge}`);
        }
        attributes.push(`Max-Age=${Math.floor(maxAge)}`);
    }
    if (expires !== undefined) {
        const expiresValue = expires instanceof Date ? expires.toUTCString() : expires;
        if (hasUnsafeChars(expiresValue, ';')) {
            throw new IllegalStateError(`Cookie "${name}" has an unsafe Expires value.`);
        }
        attributes.push(`Expires=${expiresValue}`);
    }
    if (httpOnly) attributes.push('HttpOnly');
    if (secure) attributes.push('Secure');
    attributes.push(`SameSite=${sameSite}`);
    if (partitioned) attributes.push('Partitioned');

    return HTTPHeaders.SET_COOKIE.buildValue(name, value, attributes);
}
