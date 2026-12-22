/**
 * Minimal cookie jar for {@link MockHTTP} flows.
 */

/**
 * A name→value cookie store fed by response `Set-Cookie` headers.
 *
 * Values are kept verbatim (no decoding), matching `parseCookies` on the
 * request side. Attributes other than `Max-Age <= 0` are ignored: this is a
 * flow-tracing jar for tests, not a browser.
 *
 * @example
 * ```ts
 * import { CookieJar } from '@ndigo/test';
 *
 * const jar = new CookieJar();
 * jar.absorb('lang=fr; Path=/; HttpOnly');
 * jar.toRecord(); // { lang: 'fr' }
 * jar.absorb('lang=; Max-Age=0');
 * jar.toRecord(); // {}
 * ```
 */
export class CookieJar {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * @returns The string "CookieJar".
     */
    get [Symbol.toStringTag](): string {
        return 'CookieJar';
    }

    #cookies = new Map<string, string>();

    /**
     * Number of stored cookies.
     */
    get size(): number {
        return this.#cookies.size;
    }

    /**
     * Reads a stored cookie.
     *
     * @param name - The cookie name.
     * @returns The stored value, or `undefined`.
     */
    get(name: string): string | undefined {
        return this.#cookies.get(name);
    }

    /**
     * Reports whether a cookie is stored.
     *
     * @param name - The cookie name.
     * @returns Whether the jar holds it.
     */
    has(name: string): boolean {
        return this.#cookies.has(name);
    }

    /**
     * The stored cookies as a plain record, ready for a request.
     *
     * @returns A fresh name→value record.
     */
    toRecord(): Record<string, string> {
        return Object.fromEntries(this.#cookies);
    }

    /**
     * Absorbs one `Set-Cookie` value: stores `name=value`, and deletes the
     * cookie when the value is empty or `Max-Age` is zero/negative.
     *
     * @param setCookie - The `Set-Cookie` header value.
     */
    absorb(setCookie: string): void {
        const [pair, ...attributes] = setCookie.split(';');
        const separator = pair.indexOf('=');
        if (separator <= 0) {
            return;
        }
        const name = pair.slice(0, separator).trim();
        const value = pair.slice(separator + 1).trim();
        const expired =
            value === '' ||
            attributes.some((attribute) => {
                const [key, attributeValue] = attribute.split('=');
                return key.trim().toLowerCase() === 'max-age' && Number(attributeValue) <= 0;
            });
        if (expired) {
            this.#cookies.delete(name);
        } else {
            this.#cookies.set(name, value);
        }
    }
}
