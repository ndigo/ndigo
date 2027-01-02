/**
 * Path-pattern-mapped HTTP interceptors.
 */
/// <reference lib="dom" />
// TypeScript 6.0 declaration generation fix
import { type PatternMatcher, WildcardExp } from '@ndigo/core';
import type { HTTP } from './http-client';
import type { HTTPInit, HTTPInterceptor } from './http-types';
import type {
    CompletionAwareHTTPInterceptor,
    ErrorAwareHTTPInterceptor,
    InitializationAwareHTTPInterceptor,
    RequestAwareHTTPInterceptor,
    ResponseAwareHTTPInterceptor,
} from './http-types';
import {
    likeCompletionAwareHTTPInterceptor,
    likeErrorAwareHTTPInterceptor,
    likeInitializationAwareHTTPInterceptor,
    likeRequestAwareHTTPInterceptor,
    likeResponseAwareHTTPInterceptor,
} from './http-interceptor-guards';
import type { ResponseError } from './response-error';
import { patternCache } from './http-shared';
import { is } from '@ndigo/util/types';

/**
 * `PatternMatcher` over wildcard patterns: compiles each pattern once into a
 * `WildcardExp` (cached) and tests values against it — the mapping behind
 * URL-mapped interceptors.
 *
 * @example
 * ```ts
 * import { WildcardMatcher } from '@ndigo/http';
 *
 * const matcher = new WildcardMatcher();
 *
 * console.log(matcher.match('/api/*', '/api/users')); // true
 * console.log(matcher.match('/api/*', '/admin/users')); // false
 * ```
 */
export class WildcardMatcher implements PatternMatcher<string, string> {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "WildcardMatcher".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object WildcardMatcher]"
     */
    get [Symbol.toStringTag](): string {
        return 'WildcardMatcher';
    }

    /**
     * Tests whether a value matches a wildcard pattern.
     *
     * @param pattern - The wildcard pattern to compile and cache.
     * @param value - The value to test.
     * @returns \`true\` when the pattern matches the value.
     */
    match(pattern: string, value: string): boolean {
        let wcex: WildcardExp;

        if (patternCache.has(pattern)) {
            const cached = patternCache.get(pattern);
            if (cached) {
                wcex = cached;
            } else {
                wcex = new WildcardExp(pattern);
                patternCache.set(pattern, wcex);
            }
        } else {
            wcex = new WildcardExp(pattern);
            patternCache.set(pattern, wcex);
        }

        return wcex.test(value);
    }
}

/**
 * HTTP interceptor that maps request/response patterns to handlers.
 *
 * Each include/exclude pattern is tested against both the resolved absolute
 * URL (`http://host/api/users`) and its pathname (`/api/users`). Path-only
 * patterns such as `'/api/*'` therefore match the request path on any origin,
 * while absolute patterns such as `'https://api.example.com/api/*'` scope the
 * interceptor to one origin; exclusions win over includes. The HTTP client
 * passes the resolved URL, so these documented path patterns never silently
 * become no-ops.
 *
 * @example
 * ```ts
 * import { MappedHTTPInterceptor, TimeoutHTTPInterceptor } from '@ndigo/http';
 *
 * const interceptor = new MappedHTTPInterceptor(new TimeoutHTTPInterceptor(5000), ['/api/*'], ['/api/admin/*']);
 *
 * console.log(interceptor.matches('/api/users')); // true
 * console.log(interceptor.matches('https://api.example.com/api/users')); // true
 * console.log(interceptor.matches('/api/admin/users')); // false
 * console.log(interceptor.matches('https://api.example.com/api/admin/users')); // false
 * ```
 */
export class MappedHTTPInterceptor
    implements
        CompletionAwareHTTPInterceptor,
        ErrorAwareHTTPInterceptor,
        InitializationAwareHTTPInterceptor,
        RequestAwareHTTPInterceptor,
        ResponseAwareHTTPInterceptor
{
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "MappedHTTPInterceptor".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object MappedHTTPInterceptor]"
     */
    get [Symbol.toStringTag](): string {
        return 'MappedHTTPInterceptor';
    }

    #excludePatterns!: string[];
    #includePatterns!: string[];
    #interceptor: HTTPInterceptor;

    /**
     * URL matcher used to evaluate include/exclude patterns.
     */
    urlMatcher: WildcardMatcher;

    /**
     * The wrapped interceptor that will run when the URL matches.
     */
    get interceptor(): HTTPInterceptor {
        return this.#interceptor;
    }

    /**
     * Creates a URL-scoped interceptor wrapper.
     *
     * @param interceptor - The interceptor to delegate to when a pattern matches.
     * @param includePatterns - Wildcard patterns matched against the resolved
     *   URL and its pathname that enable the interceptor.
     * @param excludePatterns - Wildcard patterns matched against the resolved
     *   URL and its pathname that disable the interceptor.
     */
    constructor(interceptor: HTTPInterceptor, includePatterns: string[], excludePatterns?: string[]) {
        this.#interceptor = interceptor;
        this.urlMatcher = new WildcardMatcher();
        this.setExcludePatterns(excludePatterns);
        this.setIncludePatterns(includePatterns);
    }

    /**
     * Tests whether the supplied URL (or pathname) is included and not excluded.
     *
     * @param url - The URL or pathname to evaluate.
     * @param matcher - Optional matcher to reuse for pattern checks.
     * @returns \`true\` when the URL should receive the wrapped interceptor.
     */
    matches(url: string, matcher?: WildcardMatcher): boolean {
        const urlMatcher = matcher || this.urlMatcher;

        if (!urlMatcher) {
            return false;
        }

        const candidates = [url];
        try {
            const pathname = new URL(url).pathname;
            if (pathname !== url) {
                candidates.push(pathname);
            }
        } catch {
            // A relative pathname is already its own candidate.
        }

        const matchesAny = (patterns: readonly string[]): boolean =>
            patterns.some((pattern) => candidates.some((value) => urlMatcher.match(pattern, value)));
        const includePatterns = this.#includePatterns ?? [];
        const excludePatterns = this.#excludePatterns ?? [];

        if (includePatterns.length > 0 && !matchesAny(includePatterns)) {
            return false;
        }
        return !(excludePatterns.length > 0 && matchesAny(excludePatterns));
    }

    /**
     * Delegates post-error handling to the wrapped interceptor when supported.
     *
     * @param error - The request failure.
     * @param request - The request that failed.
     * @param http - The HTTP client executing the request.
     * @returns A replacement response, or \`undefined\` if the interceptor does not handle errors.
     */
    async postError(error: Error, request: Request, http: HTTP): Promise<Response | undefined> {
        const interceptor = this.#interceptor;
        if (likeErrorAwareHTTPInterceptor(interceptor)) {
            return await interceptor.postError(error, request, http);
        }
    }

    /**
     * Delegates completion handling to the wrapped interceptor when supported.
     *
     * @param request - The request that completed.
     * @param response - The final response or error wrapper.
     * @param settings - The request settings the request was prepared from, when available.
     */
    postComplete(request: Request, response: Response | ResponseError, settings?: HTTPInit): void {
        const interceptor = this.#interceptor;
        if (likeCompletionAwareHTTPInterceptor(interceptor)) {
            interceptor.postComplete(request, response, settings);
        }
    }

    /**
     * Delegates response handling to the wrapped interceptor when supported.
     *
     * @param response - The response returned by fetch.
     * @param settings - The request settings used for the call.
     * @param request - The final request that was sent, when available.
     * @returns A replacement response, or \`void\` to keep the original.
     */
    async postResponse(response: Response, settings: HTTPInit, request?: Request): Promise<Response | void> {
        const interceptor = this.#interceptor;
        if (likeResponseAwareHTTPInterceptor(interceptor)) {
            return await interceptor.postResponse(response, settings, request);
        }
    }

    /**
     * Delegates initialization handling to the wrapped interceptor when supported.
     *
     * @param url - The resolved request URL.
     * @param settings - The request settings being prepared.
     * @returns \`false\` when the wrapped interceptor rejects the request.
     */
    preInit(url: URL, settings: HTTPInit): boolean {
        const interceptor = this.#interceptor;
        if (likeInitializationAwareHTTPInterceptor(interceptor)) {
            return interceptor.preInit(url, settings);
        }
        return true;
    }

    /**
     * Delegates request handling to the wrapped interceptor when supported.
     *
     * @param request - The request to inspect or replace.
     * @param http - The HTTP client executing the request.
     * @returns A replacement request, or the original request when unsupported.
     */
    async preRequest(request: Request, http: HTTP): Promise<Request | Response | void> {
        const interceptor = this.#interceptor;
        if (likeRequestAwareHTTPInterceptor(interceptor)) {
            return interceptor.preRequest(request, http);
        }
        return request;
    }

    /**
     * Replaces the patterns that block the wrapped interceptor.
     *
     * @param excludePatterns - URL patterns that disable the interceptor.
     */
    setExcludePatterns(excludePatterns: string[] = []): void {
        this.#excludePatterns = excludePatterns;
    }

    /**
     * Replaces the patterns that enable the wrapped interceptor.
     *
     * @param includePatterns - URL patterns that enable the interceptor.
     */
    setIncludePatterns(includePatterns: string[] = []): void {
        this.#includePatterns = includePatterns;
    }
}

/**
 * @internal
 */
export const isMappedHTTPInterceptor = is(MappedHTTPInterceptor) as (value: unknown) => value is MappedHTTPInterceptor;
