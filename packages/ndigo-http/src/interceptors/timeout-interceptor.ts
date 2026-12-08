/**
 * Applies request timeouts.
 */
import { ResponseError } from '../response-error';
import { isNumber } from '@ndigo/util/types';
import {
    CompletionAwareHTTPInterceptor,
    ErrorAwareHTTPInterceptor,
    HTTP,
    HTTPInit,
    InitializationAwareHTTPInterceptor,
} from '../http';
import { REQUEST_TIMEOUT } from '../response-statuses';

/**
 * Request settings for {@link TimeoutHTTPInterceptor}.
 *
 * @example
 * ```ts
 * type _Alias = TimeoutInit;
 * ```
 */
export type TimeoutInit = HTTPInit & { timeout?: number };

/**
 * Platform `setTimeout` handle — `number` in DOM environments,
 * `NodeJS.Timeout` under Node's typings.
 */
type TimeoutId = ReturnType<typeof setTimeout>;

const { defineProperty } = Reflect,
    { isInteger } = Number,
    greaterThanZero = (value: number): boolean => value > 0,
    isPositiveNumber = (value: unknown): value is number =>
        isNumber(value) && isInteger(value as number) && greaterThanZero(value);

/**
 * A live timeout: the controller its timer aborts and the platform handle.
 */
type TimeoutEntry = { controller: AbortController; timeoutId: TimeoutId };

/**
 * Abort reason identifying this interceptor's own timer. Its identity is what
 * separates a real timeout from an abort produced by the caller's signal, so
 * only the former becomes a 408 response.
 */
const TIMEOUT_REASON = new DOMException('The request timed out.', 'TimeoutError');

/**
 * Composes a caller-supplied abort signal with the timeout signal.
 *
 * Uses the platform `AbortSignal.any` when available; otherwise forwards
 * aborts manually so the timeout still cancels requests on older runtimes.
 */
function composeSignals(caller: AbortSignal | null | undefined, timeout: AbortSignal): AbortSignal {
    if (caller == null) {
        return timeout;
    }
    if (typeof AbortSignal.any === 'function') {
        return AbortSignal.any([caller, timeout]);
    }

    const controller = new AbortController();
    if (caller.aborted) {
        controller.abort(caller.reason);
    } else {
        caller.addEventListener('abort', () => controller.abort(caller.reason), { once: true });
        timeout.addEventListener('abort', () => controller.abort(timeout.reason), { once: true });
    }
    return controller.signal;
}

/**
 * Aborts slow requests and converts aborts into timeout responses.
 *
 * Each request gets its own timer, tracked against that request's settings so
 * settling one request never clears another request's pending timeout and no
 * timer outlives the request it belongs to. A caller-supplied `AbortSignal` is
 * composed with the timeout signal: caller aborts propagate as cancels, while
 * only this interceptor's own timer yields a 408. Transport failures (DNS,
 * TLS, CORS, TypeError) fall through to other error-aware interceptors or
 * propagate to the caller.
 *
 * @example
 * ```ts
 * import { TimeoutHTTPInterceptor, type TimeoutInit } from '@ndigo/http';
 *
 * const interceptor = new TimeoutHTTPInterceptor(5000);
 * const settings: TimeoutInit = {};
 *
 * interceptor.preInit(new URL('https://api.example.com/slow'), settings);
 * console.log(interceptor.timeout); // 5000
 * console.log(settings.timeout); // 5000
 * console.log(settings.signal?.aborted); // false
 * ```
 */
export class TimeoutHTTPInterceptor
    implements
        InitializationAwareHTTPInterceptor<TimeoutInit>,
        ErrorAwareHTTPInterceptor,
        CompletionAwareHTTPInterceptor
{
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "TimeoutHTTPInterceptor".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object TimeoutHTTPInterceptor]"
     */
    get [Symbol.toStringTag](): string {
        return 'TimeoutHTTPInterceptor';
    }

    /**
     * Live timers keyed by the settings object the pipeline hands to
     * `preInit` and `postComplete` — the only identity that survives request
     * replacement by other interceptors.
     */
    #timeouts = new WeakMap<HTTPInit, TimeoutEntry>();

    /** The timeout duration in milliseconds. */
    readonly timeout!: number;

    constructor(timeout: number) {
        if (!isPositiveNumber(timeout)) {
            throw new TypeError(`timeout must be a positive integer`);
        }

        /**
         * @readonly
         */
        defineProperty(this, 'timeout', {
            get: () => timeout,
            configurable: true,
            enumerable: true,
        });
    }

    /**
     * @param url - The requested URL.
     * @param settings - The HTTP request settings, including the `timeout` setting.
     * @returns Whether or not the http request should continue execution.
     */
    preInit(url: URL, settings: TimeoutInit): boolean {
        const controller = new AbortController(),
            fetchTimeout = () => {
                // The timer has fired: drop the live entry before aborting so
                // a settled request never leaves it behind.
                this.#timeouts.delete(settings);
                controller.abort(TIMEOUT_REASON);
            };

        settings.timeout = isPositiveNumber(settings.timeout) ? settings.timeout : this.timeout;
        settings.signal = composeSignals(settings.signal, controller.signal);

        // Track the timer per request settings so settling one request never
        // cancels another request's pending timeout.
        const timeoutId = setTimeout(fetchTimeout, settings.timeout);
        // Never let a pending timeout keep the process alive (HTT-REV-009).
        // The DOM's numeric handle has no `unref`; Node's does.
        const scheduled = timeoutId as { unref?: () => void };
        scheduled.unref?.();
        this.#timeouts.set(settings, { controller, timeoutId });
        return true;
    }

    /**
     * @param error - The error that was thrown
     * @param request - The HTTP request
     * @param http - The HTTP client executing the request
     * @param settings - The per-request settings, used to release the timer on the
     *   error exit path (which never reaches `postComplete` when a later
     *   error-aware interceptor throws).
     * @returns A 408 response for
     *   timed-out requests, or `undefined` so other error-aware interceptors
     *   (and finally the caller) can handle cancels and transport failures.
     */
    async postError(error: Error, request: Request, http: HTTP, settings?: HTTPInit): Promise<Response | undefined> {
        // The request settled with an error; its timer is no longer needed.
        if (settings !== undefined) {
            this.#clearTimeout(settings);
        }

        const timedOut = request.signal.reason === TIMEOUT_REASON || error === TIMEOUT_REASON;

        if (!timedOut) {
            // A caller-level abort is a cancel, not a timeout; DNS/TLS/CORS/
            // TypeError failures are not timeouts either. Let the rest of the
            // error-aware chain handle them.
            if (error.name !== 'AbortError' || request.signal.aborted) {
                return undefined;
            }
        }

        return new ResponseError(REQUEST_TIMEOUT.createResponse(''), error);
    }

    /**
     * @param request - The HTTP request
     * @param response - The HTTP response
     * @param settings - The settings the request was prepared from
     */
    postComplete(request: Request, response: Response, settings?: HTTPInit): void {
        if (settings !== undefined) {
            this.#clearTimeout(settings);
        }
    }

    #clearTimeout(settings: HTTPInit): void {
        const entry = this.#timeouts.get(settings);
        if (entry !== undefined) {
            clearTimeout(entry.timeoutId);
            this.#timeouts.delete(settings);
        }
    }
}
