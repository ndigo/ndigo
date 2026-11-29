/**
 * Dispatches by response status code.
 */
import { HTTPInit, ResponseAwareHTTPInterceptor } from '../http';

/**
 * @see {@link https://developer.mozilla.org/en-US/docs/Web/HTTP/Status}
 */

/**
 * Hooks keyed by exact HTTP status code.
 *
 * @example
 * ```ts
 * const value = {} as ResponseCodeAwareHTTPInterceptor;
 * ```
 */
export interface ResponseCodeAwareHTTPInterceptor {
    [statusCode: number]: (response: Response, settings: HTTPInit) => Promise<void>;
}

/**
 * Interceptor map keyed by numeric response code.
 */

/**
 * Dispatches response hooks based on the numeric status code.
 *
 * @example
 * ```ts
 * import { MappedResponseCodeHTTPInterceptor } from '@ndigo/http';
 *
 * let handled: number | null = null;
 * const interceptor = new MappedResponseCodeHTTPInterceptor({
 *     404: async (response) => {
 *         handled = response.status;
 *     },
 * });
 *
 * await interceptor.postResponse(new Response(null, { status: 404 }), {});
 * console.log(handled); // 404
 * ```
 */
export class MappedResponseCodeHTTPInterceptor implements ResponseAwareHTTPInterceptor {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "MappedResponseCodeHTTPInterceptor".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object MappedResponseCodeHTTPInterceptor]"
     */
    get [Symbol.toStringTag](): string {
        return 'MappedResponseCodeHTTPInterceptor';
    }

    #interceptor: ResponseCodeAwareHTTPInterceptor;

    /**
     * The wrapped interceptor map.
     */
    get interceptor() {
        return this.#interceptor;
    }

    /**
     * Creates a response-code dispatcher.
     *
     * @param interceptor - The interceptor map to wrap.
     */
    constructor(interceptor: ResponseCodeAwareHTTPInterceptor) {
        this.#interceptor = interceptor;
    }

    /**
     * Dispatches the response to a matching status-code hook.
     *
     * @param response - The response to classify.
     * @param settings - The request settings used for the call.
     * @returns A promise that settles after the matching hook completes.
     */
    async postResponse(response: Response, settings: HTTPInit): Promise<Response | void> {
        const { status } = response;
        if (status in this.#interceptor) {
            await this.#interceptor[status](response, settings);
        }
    }
}
