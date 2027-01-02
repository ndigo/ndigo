/**
 * Normalizes transport failures into response errors.
 */
import { HTTP, HTTPInit, ResponseAwareHTTPInterceptor, ErrorAwareHTTPInterceptor } from '../http';
import { ResponseError } from '../response-error';

const { defineProperty } = Reflect;

/**
 * Configuration options for the ErrorNormalizationHTTPInterceptor.
 *
 * @example
 * ```ts
 * const value = {} as ErrorNormalizationHTTPInterceptorInit;
 * ```
 */
export interface ErrorNormalizationHTTPInterceptorInit {
    /**
     * The default error type to use when a specific type cannot be determined.
     * @defaultValue 'HTTP_ERROR'
     */
    defaultErrorType?: string;
}

/**
 * HTTP interceptor that standardizes error responses into a consistent shape.
 *
 * This interceptor ensures that both network-level failures and HTTP error
 * responses are normalized into a consistent format for the application.
 *

 *
 * @example
 * ```ts
 * import { ErrorNormalizationHTTPInterceptor, HTTP } from '@ndigo/http';
 *
 * const interceptor = new ErrorNormalizationHTTPInterceptor();
 * const response = await interceptor.postError(
 *     new TypeError('Failed to fetch'),
 *     new Request('https://api.example.com/users'),
 *     new HTTP(),
 * );
 *
 * // A transport failure surfaces as an error-shaped response.
 * console.log(response instanceof Error); // true
 * console.log(response?.status); // 418
 * ```
 */
export class ErrorNormalizationHTTPInterceptor implements ResponseAwareHTTPInterceptor, ErrorAwareHTTPInterceptor {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "ErrorNormalizationHTTPInterceptor".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object ErrorNormalizationHTTPInterceptor]"
     */
    get [Symbol.toStringTag](): string {
        return 'ErrorNormalizationHTTPInterceptor';
    }

    #config: ErrorNormalizationHTTPInterceptorInit;

    /**
     * Creates a new error normalization interceptor.
     *
     * @param init - Error normalization configuration.
     */
    constructor(init: ErrorNormalizationHTTPInterceptorInit = {}) {
        this.#config = init;
    }

    /**
     * Normalizes HTTP error responses (status codes outside 200-299).
     *
     * @param response - The response to normalize.
     * @param settings - The request settings used for the call.
     * @returns A normalized response or void.
     */
    async postResponse(response: Response, settings: HTTPInit): Promise<Response | void> {
        if (response.ok) {
            return response;
        }

        // If it's not OK, we wrap it in a ResponseError if it isn't already
        // Note: NotOKHTTPInterceptor usually does this, but we ensure it here.
        throw new ResponseError(response, `HTTP Error: ${response.status} ${response.statusText}`);
    }

    /**
     * Normalizes transport or network errors.
     *
     * @param error - The failure that interrupted request execution.
     * @param request - The request that failed.
     * @param http - The HTTP client executing the request.
     * @returns A normalized response or undefined.
     */
    async postError(error: Error, request: Request, http: HTTP): Promise<Response | undefined> {
        // Cancellation and timeouts are control flow, not network failures:
        // leave them for the rest of the error-aware chain (e.g. the
        // TimeoutHTTPInterceptor) so an abort is never relabeled a network error
        // (HTT-REV-008). A caller abort with a custom reason is still an abort:
        // the request signal is the authoritative marker.
        if (request.signal.aborted || error.name === 'AbortError' || error.name === 'TimeoutError') {
            return undefined;
        }

        if (error instanceof ResponseError) {
            return undefined;
        }

        // Normalize network errors (e.g., TypeError: Failed to fetch).
        // The hook contract is "return a replacement response or undefined";
        // throwing would preempt the later error-aware interceptors. A
        // `ResponseError` is itself a `Response`, so returning it normalizes
        // the failure for the caller while letting the chain continue.
        const type = this.#config.defaultErrorType ?? 'NETWORK_ERROR';
        const normalized = new Error(type, { cause: error });
        normalized.stack = error.stack;
        const responseError = new ResponseError(undefined, normalized);
        // Preserve the original failure as the `cause` of the surfaced error.
        defineProperty(responseError, 'cause', { value: error, configurable: true });
        return responseError;
    }
}
