/**
 * Caches HTTP responses.
 */
import { HTTP, HTTPInit, RequestAwareHTTPInterceptor, ResponseAwareHTTPInterceptor } from '../http';

/**
 * Configuration options for the CacheHTTPInterceptor.
 *
 * @example
 * ```ts
 * const value = {} as CacheHTTPInterceptorInit;
 * ```
 */
export interface CacheHTTPInterceptorInit {
    /**
     * The default time-to-live for cached responses in milliseconds.
     * @defaultValue 300000 (5 minutes)
     */
    defaultTTL?: number;
    /**
     * The maximum number of responses to store in the cache.
     * @defaultValue 100
     */
    maxCacheSize?: number;
    /**
     * Headers that, if present in the request, will bypass the cache. A
     * bypassing request invalidates its existing entry and refreshes it with
     * the new response when that response is cacheable.
     * @defaultValue ['Cache-Control: no-cache']
     */
    cacheBustingHeaders?: string[];
    /**
     * Explicit opt-in to caching requests that may carry credentials: visible
     * `Authorization`/`Cookie` headers, `credentials: 'include'`, or
     * `credentials: 'same-origin'` to the current browser origin (where the
     * browser attaches HttpOnly cookies after interceptors run). Defaults to
     * `false` — credentialed requests are never served from or stored in the
     * cache. When enabled, use {@link partitionKey} (or `delete`/`clear` on
     * logout) so one principal cannot receive another's cached response.
     */
    cacheCredentialed?: boolean;
    /**
     * Optional partition key appended to the method+URL cache key — for
     * example the current user/session id. Returning `null` or `undefined`
     * skips caching (both reads and writes) for that request. Use this with
     * `cacheCredentialed: true` to keep per-principal entries.
     */
    partitionKey?: (request: Request) => string | null | undefined;
}

interface CacheEntry {
    response: Response;
    expiry: number;
    lastAccessed: number;
    /** Lower-cased `Vary` field names declared by the stored response. */
    vary: string[];
    /** Request header values for each `Vary` field at store time. */
    varyValues: Record<string, string>;
}

/** Response directives that forbid storing a response in a shared cache. */
const UNCACHEABLE_RESPONSE_DIRECTIVES: Record<string, true> = {
    'no-store': true,
    'no-cache': true,
    private: true,
};

/** Request directives that forbid using or storing a cached response. */
const UNCACHEABLE_REQUEST_DIRECTIVES: Record<string, true> = {
    'no-store': true,
    'no-cache': true,
};

/** Request directives that forbid storing the response even after a refresh. */
const NO_STORE_REQUEST_DIRECTIVES: Record<string, true> = {
    'no-store': true,
};

/** Splits a `Cache-Control` header into lower-cased directive tokens. */
function cacheControlTokens(headers: Headers): string[] {
    const value = headers.get('cache-control');
    if (value === null) {
        return [];
    }
    return value.split(',').map((token) => token.trim().toLowerCase());
}

/** Reports whether any directive name in `directives` appears in `Cache-Control`. */
function hasCacheDirective(headers: Headers, directives: Record<string, true>): boolean {
    return cacheControlTokens(headers).some((token) => {
        // A directive may carry a value (`no-cache="set-cookie"`, `max-age=0`).
        const name = token.split('=')[0];
        return directives[name] === true;
    });
}

/**
 * HTTP interceptor that provides in-memory response caching.
 *
 * This interceptor can return a cached response in `preRequest` to avoid
 * unnecessary network calls, and stores successful responses in `postResponse`.
 *
 * Only 200 OK responses to GET/HEAD requests are cached, keyed by
 * `method:url` plus an optional `partitionKey`. Requests that carry visible
 * credentials (`Authorization`/`Cookie` headers) or that may carry browser
 * ambient cookies (`credentials: 'include'`, or `'same-origin'` when the
 * target matches the current page origin) are never cached and never served
 * from cache by default, because browsers attach HttpOnly cookies after
 * interceptors run and scripts cannot read them. Public endpoints can pass
 * `credentials: 'omit'`; an app that owns a per-principal partition can opt
 * in with `cacheCredentialed: true` and `partitionKey`. Responses that forbid
 * shared caching (`Set-Cookie`, `Cache-Control: private/no-store/no-cache`,
 * `Vary: *`) are never stored, and a stored response is only replayed when
 * its `Vary` request headers match.
 *
 * A request with `Cache-Control: no-cache` (or a configured
 * `cacheBustingHeaders` match) invalidates the existing entry and refreshes
 * it with the resulting response when that response is cacheable; `no-store`
 * invalidates and never stores. `delete()`/`clear()` expose explicit
 * invalidation (for example on logout).
 *
 * Responses without a `url` (stub/mock responses) are keyed from the sent
 * request's URL when the request is available; when neither carries a URL the
 * response is not cached.
 *
 * @example
 * ```ts
 * import { CacheHTTPInterceptor, HTTP } from '@ndigo/http';
 *
 * const interceptor = new CacheHTTPInterceptor();
 * const request = new Request('https://api.example.com/users');
 * const response = new Response('cached', { status: 200 });
 * Object.defineProperty(response, 'url', { value: request.url });
 *
 * await interceptor.postResponse(response, {}, request);
 * const hit = await interceptor.preRequest(request, new HTTP());
 *
 * console.log(hit instanceof Response ? await hit.text() : null); // 'cached'
 * ```
 */
export class CacheHTTPInterceptor implements RequestAwareHTTPInterceptor, ResponseAwareHTTPInterceptor {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "CacheHTTPInterceptor".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object CacheHTTPInterceptor]"
     */
    get [Symbol.toStringTag](): string {
        return 'CacheHTTPInterceptor';
    }

    #config: CacheHTTPInterceptorInit;
    #cache: Map<string, CacheEntry> = new Map();
    /**
     * Responses handed out by `preRequest` so the same interceptor's
     * `postResponse` does not re-store them (and reset their TTL) when the
     * pipeline runs post-response hooks for a cache hit (HTT-REV-002).
     */
    #hits = new WeakSet<Response>();

    /**
     * Creates a new cache interceptor.
     *
     * @param init - Cache interceptor configuration.
     */
    constructor(init: CacheHTTPInterceptorInit = {}) {
        this.#config = init;
    }

    /**
     * Checks the cache for a matching response before the request is sent.
     *
     * @param request - The request to check.
     * @param http - The HTTP client executing the request.
     * @returns A cached Response if available and not expired, otherwise void.
     */
    async preRequest(request: Request, http: HTTP): Promise<Response | void> {
        if (request.method !== 'GET' && request.method !== 'HEAD') {
            return;
        }

        if (!this.#allowsCacheAccess(request)) {
            return;
        }

        const cacheKey = this.#cacheKeyFor(request);
        if (cacheKey === null) {
            return;
        }

        if (
            this.#shouldBypassCache(request.headers) ||
            hasCacheDirective(request.headers, UNCACHEABLE_REQUEST_DIRECTIVES)
        ) {
            // no-cache/no-store bypass invalidates any existing entry; a
            // cacheable fresh response may replace it in postResponse.
            this.#cache.delete(cacheKey);
            return;
        }

        const entry = this.#cache.get(cacheKey);

        if (entry) {
            if (Date.now() < entry.expiry && this.#matchesVary(entry, request)) {
                entry.lastAccessed = Date.now();
                // Return a clone of the response as Response bodies can only be read once
                const cached = entry.response.clone();
                this.#hits.add(cached);
                return cached;
            }
            if (Date.now() >= entry.expiry) {
                this.#cache.delete(cacheKey);
            }
        }
    }

    /**
     * Stores a successful response in the cache.
     *
     * @param response - The response to cache.
     * @param settings - The request settings used for the call.
     * @param request - The final request that was sent, when the execution
     * chain supplies it. Request-time interceptors may attach an
     * `Authorization` or `Cookie` header after `settings` is frozen, so the
     * credential and bypass gates read the sent request rather than the
     * settings snapshot.
     * @returns The response.
     */
    async postResponse(response: Response, settings: HTTPInit, request?: Request): Promise<Response | void> {
        if (response.status !== 200) {
            return response;
        }

        // A cache hit re-enters the post-response pipeline (HTT-REV-002);
        // storing it again would needlessly reset its TTL.
        if (this.#hits.has(response)) {
            return response;
        }

        const method = request?.method ?? settings.method ?? 'GET';
        const requestUrl = request?.url || response.url;
        // No request/response URL means there is no cache key. Stub responses
        // without `response.url` still cache when the sent request supplies it.
        if (!requestUrl) {
            return response;
        }
        const sentRequest =
            request ??
            new Request(requestUrl, {
                method,
                headers: settings.headers,
                credentials: settings.credentials,
            });

        // Only idempotent GET/HEAD responses are cached, and potentially
        // credentialed requests bypass unless explicitly opted in (see class docs).
        if ((sentRequest.method !== 'GET' && sentRequest.method !== 'HEAD') || !this.#allowsCacheAccess(sentRequest)) {
            return response;
        }

        const cacheKey = this.#cacheKeyFor(sentRequest);
        if (cacheKey === null) {
            return response;
        }

        if (
            hasCacheDirective(sentRequest.headers, NO_STORE_REQUEST_DIRECTIVES) ||
            this.#responseDisallowsCache(response)
        ) {
            // An explicit no-store request or an uncacheable response also
            // invalidates any stale entry for this key.
            this.#cache.delete(cacheKey);
            return response;
        }

        const vary = this.#varyFields(response);
        if (vary === null) {
            // `Vary: *` — the response can never be matched to a later request.
            this.#cache.delete(cacheKey);
            return response;
        }

        const varyValues: Record<string, string> = {};
        for (const name of vary) {
            varyValues[name] = sentRequest.headers.get(name) ?? '';
        }

        const ttl = this.#config.defaultTTL ?? 300000;

        this.#cache.set(cacheKey, {
            response: response.clone(),
            expiry: Date.now() + ttl,
            lastAccessed: Date.now(),
            vary,
            varyValues,
        });

        this.#enforceCacheSize(cacheKey);

        return response;
    }

    /**
     * Removes cached entries: by request (including its partition key), or by
     * absolute URL and method across all partitions.
     *
     * @param requestOrUrl - The request whose entry to remove, or an absolute URL.
     * @param method - The HTTP method key (`GET` or `HEAD`) when passing a URL.
     *   Defaults to `GET`.
     * @returns Whether at least one entry was removed.
     */
    delete(requestOrUrl: Request | string, method = 'GET'): boolean {
        if (typeof requestOrUrl !== 'string') {
            const key = this.#cacheKeyFor(requestOrUrl);
            return key === null ? false : this.#cache.delete(key);
        }
        const base = `${method.toUpperCase()}:${requestOrUrl}`;
        let deleted = this.#cache.delete(base);
        const prefix = `${base}\u0000`;
        for (const key of this.#cache.keys()) {
            if (key.startsWith(prefix)) {
                this.#cache.delete(key);
                deleted = true;
            }
        }
        return deleted;
    }

    /**
     * Removes every cached entry.
     */
    clear(): void {
        this.#cache.clear();
    }

    /**
     * Tests whether the request carries credentials that must not be cached:
     * visible `Authorization`/`Cookie` headers, or browser ambient cookies
     * implied by the request's credentials mode.
     */
    #hasCredentials(request: Request): boolean {
        const headers = request.headers;
        if (headers.get('authorization') !== null || headers.get('cookie') !== null) {
            return true;
        }
        if (request.credentials === 'omit') {
            return false;
        }
        if (request.credentials === 'include') {
            return true;
        }
        if (request.credentials !== 'same-origin') {
            return false;
        }
        // `same-origin` attaches cookies only when the target matches the
        // current document origin. Outside a browser (no `location`) there is
        // no ambient cookie jar, so Node/server callers keep caching.
        const currentOrigin =
            typeof globalThis.location !== 'undefined' && typeof globalThis.location.origin === 'string'
                ? globalThis.location.origin
                : null;
        if (currentOrigin === null || currentOrigin === 'null') {
            return false;
        }
        try {
            return new URL(request.url).origin === currentOrigin;
        } catch {
            return false;
        }
    }

    #allowsCacheAccess(request: Request): boolean {
        return this.#config.cacheCredentialed === true || !this.#hasCredentials(request);
    }

    #shouldBypassCache(headers: Headers): boolean {
        const bustingHeaders = this.#config.cacheBustingHeaders ?? ['Cache-Control: no-cache'];
        for (const header of bustingHeaders) {
            const [name, value] = header.split(':').map((s) => s.trim());
            if (headers.get(name) === value) {
                return true;
            }
        }
        return false;
    }

    /**
     * Tests whether a response forbids shared caching: `Set-Cookie` credentials,
     * `Cache-Control: private`/`no-store`/`no-cache`, or `Vary: *` (HTT-REV-004/005).
     */
    #responseDisallowsCache(response: Response): boolean {
        return (
            response.headers.get('set-cookie') !== null ||
            hasCacheDirective(response.headers, UNCACHEABLE_RESPONSE_DIRECTIVES)
        );
    }

    /**
     * Reads the response's `Vary` field names.
     *
     * @returns The lower-cased field names, or `null` when `Vary: *` makes the
     * response unmatchable.
     */
    #varyFields(response: Response): string[] | null {
        const value = response.headers.get('vary');
        if (value === null) {
            return [];
        }
        const fields = value
            .split(',')
            .map((field) => field.trim().toLowerCase())
            .filter((field) => field.length > 0);
        return fields.includes('*') ? null : fields;
    }

    /** Tests whether the request's `Vary` headers match the stored entry. */
    #matchesVary(entry: CacheEntry, request: Request): boolean {
        for (const name of entry.vary) {
            if ((request.headers.get(name) ?? '') !== (entry.varyValues[name] ?? '')) {
                return false;
            }
        }
        return true;
    }

    #cacheKeyFor(request: Request): string | null {
        const partition = this.#config.partitionKey?.(request);
        if (this.#config.partitionKey !== undefined && (partition === undefined || partition === null)) {
            return null;
        }
        const base = `${request.method.toUpperCase()}:${request.url}`;
        return partition === undefined || partition === null ? base : `${base}\u0000${partition}`;
    }

    #enforceCacheSize(newKey?: string): void {
        const maxSize = this.#config.maxCacheSize ?? 100;
        if (this.#cache.size > maxSize) {
            let oldestKey: string | null = null;
            let oldestTime = Infinity;

            for (const [key, entry] of this.#cache.entries()) {
                if (key === newKey) continue;
                if (entry.lastAccessed <= oldestTime) {
                    oldestTime = entry.lastAccessed;
                    oldestKey = key;
                }
            }

            if (oldestKey) {
                this.#cache.delete(oldestKey);
            }
        }
    }
}
