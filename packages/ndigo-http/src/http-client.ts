/**
 * HTTP client with interceptor support and convenience verb helpers.
 *
 * `HTTP` wraps fetch with request/response interceptors, base URL handling,
 * and verb helpers (`get`, `post`, …) for typed API calls.
 *
 * @example
 * ```ts
 * const http = new HTTP([], { baseURL: '/api' });
 * const res = await http.get('/users');
 * ```
 */
/// <reference lib="dom" />
// TypeScript 6.0 declaration generation fix
import type { Fetch, HTTPConfig, HTTPInit, HTTPInterceptor } from './http-types';
import { Constructable } from '@ndigo/core';
import { Aware, AsAware, likeAwareAnd, awareInjection } from '@ndigo/factory';
import { HTTP_CLIENT } from './context-tokens';
import { like } from '@ndigo/util/types';
import { assign, defaults, freeze } from './http-shared';
import { TransformHTTPInterceptor } from './interceptors/transform-interceptor';
import { ResponseError } from './response-error';
import { likeResponse } from './like-response';
import { isMappedHTTPInterceptor } from './http-mapped-interceptor';
import { HTTPExecutionChain, isHTTPExecutionChain } from './http-execution-chain';

/**
 * HTTP client with interceptor support and convenience verb helpers.
 *
 * @example
 * ```ts
 * import { HTTP } from '@ndigo/http';
 *
 * const http = new HTTP(
 *     [],
 *     { baseURL: 'https://api.example.com/' },
 *     async () => new Response('ok'),
 * );
 * const response = await http.get('/health');
 *
 * console.log(response.status); // 200
 * console.log(await response.text()); // 'ok'
 * ```
 */
export class HTTP {
    #fetch: Fetch;
    #interceptors: HTTPInterceptor[];

    /**
     * The default request settings used as the base for each request.
     */
    settings: HTTPInit;

    get [Symbol.toStringTag](): string {
        return 'HTTP';
    }

    /**
     * The interceptors configured for this client instance.
     */
    get interceptors(): HTTPInterceptor[] {
        return this.#interceptors;
    }

    /**
     * Create a new HTTP client instance with optional configuration.
     *
     * This is the recommended way to create HTTP clients for direct use.
     * For dependency injection scenarios (e.g., with ApplicationContext),
     * use the constructor directly.
     *
     * @param config - Configuration options for the HTTP client
     *   - `baseURL` - Base URL for resolving relative URLs
     *   - `params` - Default query parameters to include in all requests
     *   - `interceptors` - Optional HTTP interceptors
     *   - `fetch` - Optional custom fetch implementation (defaults to globalThis.fetch)
     *
     * @returns A configured HTTP client instance
     *
     * @example
     * ```ts
     * // Direct construction (recommended for standalone use)
     * const api = HTTP.create({
     *     baseURL: 'https://api.example.com/',
     *     headers: { 'Authorization': 'Bearer token123' },
     *     params: { 'version': 'v2' }
     * });
     * ```
     *
     * @example
     * ```ts
     * // With interceptors
     * const api = HTTP.create({
     *     baseURL: 'https://api.example.com/',
     *     interceptors: [
     *         new TimeoutHTTPInterceptor(5000),
     *         new LoggingInterceptor()
     *     ]
     * });
     * ```
     *
     * @see the constructor for dependency injection scenarios
     */
    static create(config: HTTPConfig = {}): HTTP {
        const { interceptors = [], fetch, requestTransforms = [], responseTransforms = [], ...init } = config;

        const resolvedInterceptors: HTTPInterceptor[] = [...interceptors];

        if (requestTransforms.length || responseTransforms.length) {
            resolvedInterceptors.push(new TransformHTTPInterceptor(requestTransforms, responseTransforms));
        }

        return new HTTP(resolvedInterceptors, init, fetch);
    }

    /**
     * Create a new HTTP client instance.
     *
     * This constructor is designed for dependency injection scenarios where
     * interceptors, settings, and fetch implementation are managed by a
     * container (e.g., ApplicationContext with AsHTTPStrategy).
     *
     * For direct construction, prefer using the static factory method HTTP.create().
     *
     * @param interceptors - Array of HTTP interceptors to apply
     * @param init - Initial configuration settings
     * @param fetch - Fetch implementation (defaults to globalThis.fetch)
     *
     * @example
     * ```ts
     * // Dependency injection pattern (AsHTTPStrategy)
     * class Consumer {
     *   getHTTP(fetch: Fetch = globalThis.fetch): HTTP {
     *     const { httpInterceptors, httpSettings } = this;
     *     return new HTTP(httpInterceptors, httpSettings, fetch);
     *   }
     * }
     * ```
     *
     * @example
     * ```ts
     * // Direct construction (when DI is not used)
     * const http = new HTTP(
     *     [new TimeoutHTTPInterceptor(5000)],
     *     { baseURL: 'https://api.example.com/' }
     * );
     * ```
     *
     * @see {@link HTTP.create} for a cleaner API when not using DI
     */
    constructor(
        interceptors: HTTPInterceptor[] = [],
        init: HTTPInit = defaults,
        fetch = globalThis.fetch.bind(globalThis)
    ) {
        this.#interceptors = interceptors;
        this.#fetch = fetch;
        this.settings = init === defaults ? assign({}, init) : assign({}, defaults, init);
    }

    /**
     * Sends an HTTP request through the interceptor chain.
     *
     * @param input - The request URL.
     * @param init - Request options.
     * @returns The final response.
     */
    async request(input: string, init: HTTPInit | null = null): Promise<Response> {
        const { settings, url } = this.#prepare(input, init);

        // No interceptors, so simplify execution
        if (!this.#interceptors.length) {
            freeze(settings);
            const directRequest = new Request(url.toString(), settings);
            try {
                return await this.#fetch(directRequest);
            } catch (error) {
                return new ResponseError(undefined, error as Error);
            }
        }

        const chain = this._getHTTPExecutionChain(this, url.href);

        if (chain.applyPreInit(url, settings) === false) {
            const cancelled = new Response(null, settings);
            this.#completeCancelled(chain, url, settings, cancelled);
            return cancelled;
        }

        freeze(settings);

        let request = new Request(url.toString(), settings);
        let response: Response | undefined;

        try {
            const preRequestResult = await chain.applyPreRequest(request, this, settings);
            if (likeResponse(preRequestResult)) {
                // A short-circuit (e.g. a cache hit) is still a response
                // the pipeline must observe: run the postResponse
                // transforms so hits and misses agree (HTT-REV-002).
                response = await chain.applyPostResponse(preRequestResult, settings, request);
            } else {
                request = preRequestResult as Request;
                response = await this.#fetch(request);
                response = await chain.applyPostResponse(response, settings, request);
            }
        } catch (error) {
            // Failures raised before fetch (e.g. by a request transform)
            // follow the same error/completion contract as transport ones.
            try {
                response = await chain.applyPostError(error as Error, request, this, settings);
            } catch (postErrorFailure) {
                // A throwing error-aware interceptor must not strand
                // per-request resources (e.g. the timeout timer): complete
                // the request before propagating the failure (HTT-REV-009).
                chain.applyPostComplete(request, new ResponseError(undefined, postErrorFailure as Error), settings);
                throw postErrorFailure;
            }

            if (!likeResponse(response)) {
                response = likeResponse(error)
                    ? error
                    : error instanceof ResponseError
                      ? error
                      : new ResponseError(undefined, error as Error);
            }
        } finally {
            if (response) {
                chain.applyPostComplete(request, response, settings);
            }
        }

        return response;
    }

    /**
     * Merges instance settings, headers, base URL, and query parameters into
     * the per-request settings.
     *
     * @param input - The request URL.
     * @param init - Request options.
     * @returns The merged settings and resolved URL.
     */
    #prepare(input: string, init: HTTPInit | null): { settings: HTTPInit; url: URL } {
        const settings = init === null ? assign({}, this.settings) : assign({}, this.settings, init);

        // Merge only when there is something to merge: an unconditional
        // Headers construction is pure allocation on the common bare request.
        // The merged copy is always fresh, so interceptors can never mutate
        // the client's defaults.
        const instanceHeaders = this.settings.headers;
        const requestHeaders = init?.headers;
        if (instanceHeaders !== undefined || requestHeaders !== undefined) {
            const mergedHeaders = new Headers(instanceHeaders ?? undefined);
            if (requestHeaders !== undefined) {
                new Headers(requestHeaders ?? undefined).forEach((value, key) => mergedHeaders.set(key, value));
            }
            settings.headers = mergedHeaders;
        }

        const candidateBase =
            settings.baseURL || (typeof location !== 'undefined' ? location.href : 'http://localhost/');
        // A relative base (e.g. '/') makes `new URL(input, base)` throw in
        // Node's parser even for absolute inputs — only absolute bases are
        // trusted, otherwise the platform default applies.
        const baseURL =
            candidateBase && /^[a-z][a-z\d+.-]*:\/\//i.test(candidateBase)
                ? candidateBase
                : typeof location !== 'undefined'
                  ? location.href
                  : 'http://localhost/';
        const url = new URL(input, baseURL);

        // Merge instance and request query parameters, allocating the
        // URLSearchParams pair only when a parameter source exists.
        const instanceParams = this.settings.params;
        const requestParams = init?.params;
        if (instanceParams !== undefined || requestParams !== undefined) {
            const mergedParams = new URLSearchParams(instanceParams ?? undefined);
            if (requestParams !== undefined) {
                new URLSearchParams(requestParams ?? undefined).forEach((value, key) => mergedParams.set(key, value));
            }
            mergedParams.forEach((value, key) => {
                url.searchParams.set(key, value);
            });
        }

        return { settings, url };
    }

    /**
     * Runs completion hooks for a request cancelled before fetch executes.
     *
     * A pre-init cancellation never reaches the normal completion path, so
     * per-request resources (e.g. the timeout interceptor's timer) would
     * otherwise outlive the request (HTT-REV-009). The request is rebuilt from
     * the settings purely so completion hooks have a subject.
     *
     * @param chain - The execution chain to notify.
     * @param url - The resolved request URL.
     * @param settings - The per-request settings.
     * @param response - The cancellation response returned to the caller.
     */
    #completeCancelled(chain: HTTPExecutionChain, url: URL, settings: HTTPInit, response: Response): void {
        try {
            chain.applyPostComplete(new Request(url.toString(), settings), response, settings);
        } catch {
            // A body-bearing settings object can make Request construction
            // throw; the cancellation itself must still succeed. Completion
            // cleanup is best-effort here.
        }
    }

    /**
     * Sends a CONNECT request.
     *
     * @param input - The request URL.
     * @param init - Request options.
     * @returns The final response.
     */
    async connect(input: string, init: HTTPInit = {}): Promise<Response> {
        init ??= {};
        init.method = 'CONNECT';
        return this.request(input, init);
    }

    /**
     * Sends a DELETE request.
     *
     * @param input - The request URL.
     * @param init - Request options.
     * @returns The final response.
     */
    async delete(input: string, init: HTTPInit = {}): Promise<Response> {
        init ??= {};
        init.method = 'DELETE';
        return this.request(input, init);
    }

    /**
     * Sends a GET request.
     *
     * @param input - The request URL.
     * @param init - Request options.
     * @returns The final response.
     */
    async get(input: string, init: HTTPInit = {}): Promise<Response> {
        init ??= {};
        init.method = 'GET';
        return this.request(input, init);
    }

    /**
     * Sends a HEAD request.
     *
     * @param input - The request URL.
     * @param init - Request options.
     * @returns The final response.
     */
    async head(input: string, init: HTTPInit = {}): Promise<Response> {
        init ??= {};
        init.method = 'HEAD';
        return this.request(input, init);
    }

    /**
     * Sends an OPTIONS request.
     *
     * @param input - The request URL.
     * @param init - Request options.
     * @returns The final response.
     */
    async options(input: string, init: HTTPInit = {}): Promise<Response> {
        init ??= {};
        init.method = 'OPTIONS';
        return this.request(input, init);
    }

    /**
     * Sends a PATCH request.
     *
     * @param input - The request URL.
     * @param init - Request options.
     * @returns The final response.
     */
    async patch(input: string, init: HTTPInit = {}): Promise<Response> {
        init ??= {};
        init.method = 'PATCH';
        return this.request(input, init);
    }

    /**
     * Sends a POST request.
     *
     * @param input - The request URL.
     * @param init - Request options.
     * @returns The final response.
     */
    async post(input: string, init: HTTPInit = {}): Promise<Response> {
        init ??= {};
        init.method = 'POST';
        return this.request(input, init);
    }

    /**
     * Sends a PUT request.
     *
     * @param input - The request URL.
     * @param init - Request options.
     * @returns The final response.
     */
    async put(input: string, init: HTTPInit = {}): Promise<Response> {
        init ??= {};
        init.method = 'PUT';
        return this.request(input, init);
    }

    /**
     * Sends a TRACE request.
     *
     * @param input - The request URL.
     * @param init - Request options.
     * @returns The final response.
     */
    async trace(input: string, init: HTTPInit = {}): Promise<Response> {
        init ??= {};
        init.method = 'TRACE';
        return this.request(input, init);
    }

    /**
     * Builds the interceptor chain for one request, filtering path-mapped
     * interceptors by URL.
     *
     * @param http - The client or an existing chain.
     * @param url - The request URL used for include/exclude matching.
     * @returns The execution chain.
     */
    protected _getHTTPExecutionChain(http: HTTP | HTTPExecutionChain, url: string): HTTPExecutionChain {
        const chain = isHTTPExecutionChain(http) ? http : new HTTPExecutionChain(http),
            interceptors = this.#interceptors,
            length = interceptors?.length;

        if (length) {
            for (let index = 0; index < length; index++) {
                const interceptor = interceptors[index];
                if (isMappedHTTPInterceptor(interceptor)) {
                    if (interceptor.matches(url)) {
                        chain.addInterceptor(interceptor.interceptor);
                    }
                } else {
                    chain.addInterceptor(interceptor);
                }
            }
        }

        return chain;
    }
}

/**
 * Marks an object that can receive an {@link HTTP} client.
 *
 * @example
 * ```ts
 * const value = {} as HTTPAware;
 * ```
 */
export interface HTTPAware extends Aware {
    /**
     * Sets the HTTP client used by the receiver.
     *
     * @param http - The HTTP client to attach.
     */
    setHttp(http: HTTP): void;
}

/**
 * Mixes HTTP-client awareness into a base class.
 *
 * @param superclass - Base class to extend.
 * @returns A subclass that can receive an HTTP client.
 */
export const AsHTTPAware = <T extends Constructable>(superclass: T): Constructable<HTTPAware> & T => {
    // The declared binding rides the mixin the contract documents;
    // the marker's typed token keeps the injection compile-checked here.
    @awareInjection({ token: HTTP_CLIENT, setter: 'setHttp' })
    class HTTPAwareMixin extends AsAware(superclass) implements HTTPAware {
        http: HTTP | null = null;
        setHttp(http: HTTP): void {
            Reflect.defineProperty(this, 'http', {
                value: http,
                configurable: true,
                enumerable: false,
                writable: false,
            });
        }
    }
    return HTTPAwareMixin;
};

/**
 * Tests whether a value looks like HTTP-client-aware state.
 *
 * @param value - The candidate value.
 * @returns Whether the value can receive an HTTP client.
 */
export const likeHTTPAware = likeAwareAnd(like({ setHttp: Function })) as (value: unknown) => value is HTTPAware;
