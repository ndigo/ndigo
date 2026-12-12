/**
 * Dispatches by response status.
 */
import { HTTPInit, ResponseAwareHTTPInterceptor, rebuildResponse } from '../http';

/**
 * Configuration options for the StatusHTTPInterceptor.
 *
 * @example
 * ```ts
 * const value = {} as StatusHTTPInterceptorConfig;
 * ```
 */
export interface StatusHTTPInterceptorConfig {
    /**
     * A mapping of HTTP status codes to application-specific status strings.
     * @example
     * ```ts
     * const statusMappings = { 200: 'SUCCESS', 404: 'NOT_FOUND', 500: 'SERVER_ERROR' };
     * ```
     */
    statusMappings?: Record<number, string>;
    /**
     * The default status string to use when no mapping is found.
     * @defaultValue 'UNKNOWN'
     */
    defaultStatus?: string;
}

/**
 * HTTP interceptor that normalizes HTTP status codes into consistent application-level status representations.
 *
 * This interceptor adds a normalized status string to the response, which can be used by the
 * application to handle responses without relying on numeric HTTP codes.
 *

 *
 * @example
 * ```ts
 * import { StatusHTTPInterceptor } from '@ndigo/http';
 *
 * const interceptor = new StatusHTTPInterceptor({ statusMappings: { 404: 'NOT_FOUND' }, defaultStatus: 'UNKNOWN' });
 * const response = await interceptor.postResponse(new Response(null, { status: 404 }), {});
 *
 * console.log(response instanceof Response ? response.headers.get('X-App-Status') : null); // 'NOT_FOUND'
 * ```
 */
export class StatusHTTPInterceptor implements ResponseAwareHTTPInterceptor {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "StatusHTTPInterceptor".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object StatusHTTPInterceptor]"
     */
    get [Symbol.toStringTag](): string {
        return 'StatusHTTPInterceptor';
    }

    #config: StatusHTTPInterceptorConfig;

    /**
     * Creates a new status interceptor.
     *
     * @param config - Status interceptor configuration.
     */
    constructor(config: StatusHTTPInterceptorConfig = {}) {
        this.#config = config;
    }

    /**
     * Normalizes the HTTP status code of the response.
     *
     * @param response - The response to normalize.
     * @param settings - The request settings used for the call.
     * @returns The response.
     */
    async postResponse(response: Response, settings: HTTPInit): Promise<Response | void> {
        const status = response.status;
        const normalizedStatus = this.#config.statusMappings?.[status] ?? this.#config.defaultStatus ?? 'UNKNOWN';

        // We can't modify the Response object directly, so we create a new one
        // with the same properties but adding a custom header for the normalized status.
        const newHeaders = new Headers(response.headers);
        newHeaders.set('X-App-Status', normalizedStatus);

        // Rebuild from a clone: moving the live body stream into a new
        // Response leaves the original unreadable for anyone still holding it.
        return rebuildResponse(response, response.clone().body, newHeaders);
    }
}
