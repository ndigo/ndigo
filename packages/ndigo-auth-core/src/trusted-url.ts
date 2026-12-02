/**
 * Remote-URL trust checks shared by the auth adapters.
 */
import { IllegalStateError } from '@ndigo/core';

/**
 * Reports whether `hostname` is a loopback address (localhost, 127.x, ::1, …).
 *
 * @param hostname - The hostname to test.
 * @returns `true` when the host is loopback.
 *
 * @example
 * ```ts
 * isLoopbackHost('localhost'); // true
 * isLoopbackHost('auth.example.com'); // false
 * ```
 */
export function isLoopbackHost(hostname: string): boolean {
    const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return (
        host === 'localhost' ||
        host === '::1' ||
        host === '::ffff:127.0.0.1' ||
        (host.startsWith('127.') && host.split('.').length === 4) ||
        host.endsWith('.localhost')
    );
}

/**
 * Enforces HTTPS (loopback exempt) for a remote URL an adapter fetches
 * credentials or keys from.
 *
 * @param url - The URL to check.
 * @param label - The configuration label used in the error message.
 * @throws `IllegalStateError` when the protocol is not `https:` and the host
 *   is not loopback.
 *
 * @example
 * ```ts
 * assertHttpsUrl(new URL('https://auth.example.com/jwks'), 'jwksUrl'); // ok
 * assertHttpsUrl(new URL('http://auth.example.com/jwks'), 'jwksUrl'); // throws
 * ```
 */
export function assertHttpsUrl(url: URL, label: string): void {
    if (url.protocol !== 'https:' && !isLoopbackHost(url.hostname)) {
        throw new IllegalStateError(`${label} must use HTTPS (loopback exempt): ${url.protocol} is not allowed`);
    }
}
