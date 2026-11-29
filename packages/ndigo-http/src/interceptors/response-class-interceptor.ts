/**
 * Dispatches by response class (1xx/2xx/…).
 */
import { JSONObject } from '@ndigo/core';
import { like } from '@ndigo/util/types';
import { HTTPInit, ResponseAwareHTTPInterceptor } from '../http';
import { ResponseError } from '../response-error';
import ResponseStatus from '../response-status';

/**
 * @see {@link https://developer.mozilla.org/en-US/docs/Web/HTTP/Status}
 */

/**
 * Handles informational responses.
 *
 * @example
 * ```ts
 * const value = {} as InformationAwareHTTPInterceptor;
 * ```
 */
export interface InformationAwareHTTPInterceptor {
    /**
     * Handles informational responses.
     *
     * @param response - The response.
     * @param settings - The request settings.
     * @returns Optional model data.
     */
    postInformationalResponse(response: Response, settings: HTTPInit): Promise<JSONObject | void>;
}

/**
 * Handles successful responses.
 *
 * @example
 * ```ts
 * const value = {} as SuccessAwareHTTPInterceptor;
 * ```
 */
export interface SuccessAwareHTTPInterceptor {
    /**
     * Handles successful responses.
     *
     * @param response - The response.
     * @param settings - The request settings.
     * @returns Optional model data.
     */
    postSuccessfulResponse(response: Response, settings: HTTPInit): Promise<JSONObject | void>;
}

/**
 * Handles redirect responses.
 *
 * @example
 * ```ts
 * const value = {} as RedirectAwareHTTPInterceptor;
 * ```
 */
export interface RedirectAwareHTTPInterceptor {
    /**
     * Handles redirect responses.
     *
     * @param response - The response.
     * @param settings - The request settings.
     * @returns Optional model data.
     */
    postRedirectResponse(response: Response, settings: HTTPInit): Promise<JSONObject | void>;
}

/**
 * Handles client error responses.
 *
 * @example
 * ```ts
 * const value = {} as ClientErrorAwareHTTPInterceptor;
 * ```
 */
export interface ClientErrorAwareHTTPInterceptor {
    /**
     * Handles client error responses.
     *
     * @param response - The response.
     * @param settings - The request settings.
     * @returns Optional model data.
     */
    postClientErrorResponse(response: Response, settings: HTTPInit): Promise<JSONObject | void>;
}

/**
 * Handles server error responses.
 *
 * @example
 * ```ts
 * const value = {} as ServerErrorAwareHTTPInterceptor;
 * ```
 */
export interface ServerErrorAwareHTTPInterceptor {
    /**
     * Handles server error responses.
     *
     * @param response - The response.
     * @param settings - The request settings.
     * @returns Optional model data.
     */
    postServerErrorResponse(response: Response, settings: HTTPInit): Promise<JSONObject | void>;
}

/**
 * Union of all response-class-specific interceptor roles.
 *
 * @example
 * ```ts
 * type _Alias = ResponseClassAwareHTTPInterceptor;
 * ```
 */
export type ResponseClassAwareHTTPInterceptor =
    | InformationAwareHTTPInterceptor
    | SuccessAwareHTTPInterceptor
    | RedirectAwareHTTPInterceptor
    | ClientErrorAwareHTTPInterceptor
    | ServerErrorAwareHTTPInterceptor;

/**
 * Tests whether a value exposes `postInformationalResponse()`.
 *
 * @param value - The value to test.
 * @returns `true` when the value is informational-response-aware.
 */
export const likeInformationAwareHTTPInterceptor = like({ postInformationalResponse: Function }) as (
    value: unknown
) => value is InformationAwareHTTPInterceptor;

/**
 * Tests whether a value exposes `postSuccessfulResponse()`.
 *
 * @param value - The value to test.
 * @returns `true` when the value is success-response-aware.
 */
export const likeSuccessAwareHTTPInterceptor = like({ postSuccessfulResponse: Function }) as (
    value: unknown
) => value is SuccessAwareHTTPInterceptor;

/**
 * Tests whether a value exposes `postRedirectResponse()`.
 *
 * @param value - The value to test.
 * @returns `true` when the value is redirect-response-aware.
 */
export const likeRedirectAwareHTTPInterceptor = like({ postRedirectResponse: Function }) as (
    value: unknown
) => value is RedirectAwareHTTPInterceptor;

/**
 * Tests whether a value exposes `postClientErrorResponse()`.
 *
 * @param value - The value to test.
 * @returns `true` when the value is client-error-response-aware.
 */
export const likeClientErrorAwareHTTPInterceptor = like({ postClientErrorResponse: Function }) as (
    value: unknown
) => value is ClientErrorAwareHTTPInterceptor;

/**
 * Tests whether a value exposes `postServerErrorResponse()`.
 *
 * @param value - The value to test.
 * @returns `true` when the value is server-error-response-aware.
 */
export const likeServerErrorAwareHTTPInterceptor = like({ postServerErrorResponse: Function }) as (
    value: unknown
) => value is ServerErrorAwareHTTPInterceptor;

/**
 * Dispatches response hooks based on the response status class.
 *
 * @example
 * ```ts
 * import { MappedResponseClassHTTPInterceptor } from '@ndigo/http';
 *
 * let handled = '';
 * const interceptor = new MappedResponseClassHTTPInterceptor({
 *     async postClientErrorResponse(response) {
 *         handled = `client error ${response.status}`;
 *     },
 * });
 *
 * await interceptor.postResponse(new Response(null, { status: 404 }), {});
 * console.log(handled); // 'client error 404'
 * ```
 */
export class MappedResponseClassHTTPInterceptor implements ResponseAwareHTTPInterceptor {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "MappedResponseClassHTTPInterceptor".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object MappedResponseClassHTTPInterceptor]"
     */
    get [Symbol.toStringTag](): string {
        return 'MappedResponseClassHTTPInterceptor';
    }

    #interceptor: ResponseClassAwareHTTPInterceptor;
    #hasInformationAwareInterceptor: boolean;
    #hasSuccessAwareInterceptor: boolean;
    #hasRedirectAwareInterceptor: boolean;
    #hasClientErrorAwareInterceptor: boolean;
    #hasServerErrorAwareInterceptor: boolean;

    /**
     * The wrapped interceptor that receives class-specific callbacks.
     */
    get interceptor() {
        return this.#interceptor;
    }

    /**
     * Creates a response-class dispatcher.
     *
     * @param interceptor - The interceptor to wrap.
     */
    constructor(interceptor: ResponseClassAwareHTTPInterceptor) {
        this.#interceptor = interceptor;
        this.#hasInformationAwareInterceptor = likeInformationAwareHTTPInterceptor(interceptor);
        this.#hasSuccessAwareInterceptor = likeSuccessAwareHTTPInterceptor(interceptor);
        this.#hasRedirectAwareInterceptor = likeRedirectAwareHTTPInterceptor(interceptor);
        this.#hasClientErrorAwareInterceptor = likeClientErrorAwareHTTPInterceptor(interceptor);
        this.#hasServerErrorAwareInterceptor = likeServerErrorAwareHTTPInterceptor(interceptor);
    }

    /**
     * Dispatches the response to the appropriate class-specific hook.
     *
     * @param response - The response to classify.
     * @param settings - The request settings used for the call.
     * @returns A promise that settles after the matching hook completes.
     */
    async postResponse(response: Response, settings: HTTPInit): Promise<Response | void> {
        if (response.ok && this.#hasSuccessAwareInterceptor) {
            await (this.#interceptor as SuccessAwareHTTPInterceptor).postSuccessfulResponse(response, settings);
        } else {
            const status = ResponseStatus.for(response);
            if (status.isInformationClass && this.#hasInformationAwareInterceptor) {
                await (this.#interceptor as InformationAwareHTTPInterceptor).postInformationalResponse(
                    response,
                    settings
                );
            } else if (status.isRedirectClass && this.#hasRedirectAwareInterceptor) {
                await (this.#interceptor as RedirectAwareHTTPInterceptor).postRedirectResponse(response, settings);
            } else if (status.isClientErrorClass && this.#hasClientErrorAwareInterceptor) {
                await (this.#interceptor as ClientErrorAwareHTTPInterceptor).postClientErrorResponse(
                    response,
                    settings
                );
            } else if (status.isServerErrorClass && this.#hasServerErrorAwareInterceptor) {
                await (this.#interceptor as ServerErrorAwareHTTPInterceptor).postServerErrorResponse(
                    response,
                    settings
                );
            } else if (response instanceof ResponseError) {
                throw response;
            } else {
                throw new ResponseError(response, `Invalid status code: ${status.code}`);
            }
        }
    }
}
