/**
 * Retries failed requests.
 */
import { HTTPInit, HTTPMethod, ErrorAwareHTTPInterceptor, RequestAwareHTTPInterceptor, HTTP } from '../http';
import { isAbortError, ResponseError } from '../response-error';
import { isError } from '@ndigo/util';

/**
 * Configuration options for the retry interceptor.
 *
 * @example
 * ```ts
 * type _Alias = RetryInit;
 * ```
 */
export type RetryInit = HTTPInit & {
    /**
     * The maximum number of retry attempts.
     * @defaultValue 0
     */
    retryLimit?: number;

    /**
     * The fixed interval (in seconds, 1–120) to wait between retries.
     * @defaultValue 0
     */
    retryBufferInterval?: number;

    /**
     * Response header whose value (in seconds) overrides `retryBufferInterval`.
     * Commonly set to `'Retry-After'`.
     */
    retryHeader?: string;

    /**
     * HTTP status codes that are eligible for retry.
     * Defaults to the transient/retryable set (`408`, `429`, `500`, `502`,
     * `503`, `504`). An explicit empty array means every status is eligible.
     */
    retryStatusCodes?: number[];

    /**
     * HTTP methods that are eligible for retry.
     * Defaults to the idempotent set (RFC 9110 §9.2.2): `GET`, `HEAD`,
     * `OPTIONS`, `PUT`, `DELETE`, `TRACE`. Replaying a non-idempotent request
     * (e.g. `POST`) is opt-in. An explicit empty array means every method is
     * eligible.
     */
    retryMethods?: HTTPMethod[];

    /**
     * Whether transport/network failures (no HTTP response: dead host,
     * refused connection, DNS failure) are retried. Defaults to `true`.
     * Transport failures are retried independently of `retryStatusCodes`, so
     * the placeholder `418` status is never overloaded; caller aborts are
     * never retried. Set `false` to retry only response statuses.
     */
    retryTransport?: boolean;
};

/**
 * Methods retried by default: the idempotent set from RFC 9110 §9.2.2. A
 * retried non-idempotent request can duplicate a side effect, so it is opt-in
 * via {@link RetryInit.retryMethods}.
 */
const IDEMPOTENT_METHODS: HTTPMethod[] = ['GET', 'HEAD', 'OPTIONS', 'PUT', 'DELETE', 'TRACE'];

/**
 * Status codes retried by default: the transient/retryable responses
 * (timeout, rate limiting, and server-side failures).
 */
const RETRYABLE_STATUS_CODES = [408, 429, 500, 502, 503, 504];

/**
 * Out-of-band retry-attempt counter.
 *
 * It is stored on the per-request settings object rather than a request header:
 * the settings object is created once per `HTTP.request` call and survives the
 * `Request` rebuilds other interceptors perform, so the counter travels with
 * the request without ever going on the wire (and cannot be forged by a caller).
 *
 * @internal
 */
const RETRY_ATTEMPT = Symbol('ndigo.http.retry-attempt');

/** The per-request settings object carrying the internal retry counter. */
type RetrySettings = HTTPInit & { [RETRY_ATTEMPT]?: number };

/**
 * Retries failed HTTP requests up to a configurable limit.
 *
 * Retry state is keyed on the per-request settings object (threaded into
 * `preRequest`/`postError` by the execution chain) rather than on the `Request`
 * object, because other interceptors replace the `Request` before it reaches
 * fetch. The undisturbed body clone captured in `preRequest` and the attempt
 * counter both therefore survive `new Request(...)`.
 *
 * @example
 * ```ts
 * import { HTTP, NotOKHTTPInterceptor, RetryHTTPInterceptor } from '@ndigo/http';
 *
 * let attempts = 0;
 * const http = HTTP.create({
 *     baseURL: 'https://api.example.com/',
 *     interceptors: [new NotOKHTTPInterceptor(), new RetryHTTPInterceptor({ retryLimit: 3 })],
 *     fetch: async () => {
 *         attempts += 1;
 *         return new Response(null, { status: 404 });
 *     },
 * });
 *
 * const response = await http.get('/users');
 * console.log(attempts); // 1 (404 is not retryable)
 * console.log(response.status); // 404
 * ```
 */
export class RetryHTTPInterceptor implements ErrorAwareHTTPInterceptor, RequestAwareHTTPInterceptor {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "RetryHTTPInterceptor".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object RetryHTTPInterceptor]"
     */
    get [Symbol.toStringTag](): string {
        return 'RetryHTTPInterceptor';
    }

    readonly #config: RetryInit;
    /**
     * Undisturbed `Request.clone()` per live request, captured in
     * `preRequest` before fetch reads the body stream. The failed request's
     * body is consumed/disturbed by the time `postError` runs, so a retry
     * must be rebuilt from this clone to keep the original payload. Keyed on
     * the per-request settings object so it survives request replacement.
     */
    readonly #pristineClones = new WeakMap<object, Request>();

    /**
     * Creates a new retry interceptor.
     *
     * @param init - Retry configuration.  All fields are optional and
     *   default to the most conservative behaviour (zero retries, idempotent
     *   methods, retryable statuses only).
     */
    constructor(init: RetryInit = {}) {
        this.#config = init;
    }

    /**
     * Captures an undisturbed clone of each outgoing request so a later
     * retry can re-issue it with the original body intact.
     *
     * @param request - The request being sent.
     * @param http - The HTTP client executing the request.
     * @param settings - The per-request settings object used as the stable
     *   identity for the clone (falls back to the request itself when absent).
     * @returns Nothing; the request passes through unchanged.
     */
    async preRequest(request: Request, http: HTTP, settings?: HTTPInit): Promise<Request | void> {
        this.#pristineClones.set(settings ?? request, request.clone());
    }

    /**
     * Potentially retries the failed request according to the configured policy.
     *
     * Transport failures (no HTTP response) are retried by default independently
     * of `retryStatusCodes`; real response statuses use the configured allowlist.
     * Caller aborts are never retried and resolve as an abort
     * {@link ResponseError} (`isAbortError`).
     *
     * Returns `undefined` (letting the error propagate) when:
     * - `retryLimit` is 0 or unset
     * - The attempt ceiling has already been reached
     * - The request method is not retryable
     * - The response status is not retryable (or transport retries are disabled)
     * - The caller has already aborted the request
     *
     * @param error - The error thrown during the request.
     * @param request - The original request object.
     * @param http - The owning HTTP client used to issue the retry.
     * @param settings - The per-request settings object carrying the stable
     *   retry identity and the out-of-band attempt counter.
     * @returns A promise that resolves to the retried response, or `undefined`.
     */
    async postError(error: Error, request: Request, http: HTTP, settings?: HTTPInit): Promise<Response | undefined> {
        const responseError = error instanceof ResponseError ? error : undefined;

        // A caller abort (or a timeout, which TimeoutHTTPInterceptor owns) is
        // final: never issue a retry for it.
        if (
            responseError?.aborted ||
            request.signal.aborted ||
            error.name === 'AbortError' ||
            error.name === 'TimeoutError'
        ) {
            return undefined;
        }

        const retryTransport = this.#config.retryTransport ?? true;
        const retryable =
            responseError === undefined
                ? retryTransport
                : responseError.transport
                  ? retryTransport
                  : this.#shouldRetryStatus(responseError.status);
        if (!retryable) {
            return undefined;
        }

        const retryLimit = this.#config.retryLimit ?? 0;
        if (retryLimit <= 0) {
            return undefined;
        }

        // The clone captured in preRequest is keyed by the settings object,
        // which is stable across the Request rebuilds other interceptors do.
        const base = this.#pristineClones.get(settings ?? request) ?? request;

        if (!this.#shouldRetryMethod(base.method)) {
            return undefined;
        }

        // The attempt counter travels out of band on the settings object, so
        // it survives each retry's new Request without a wire header.
        // Reason for the cast: the symbol key is internal to this module.
        const retrySettings = settings as RetrySettings | undefined;
        const currentAttempt = retrySettings?.[RETRY_ATTEMPT] ?? 0;
        if (currentAttempt >= retryLimit) {
            return undefined;
        }

        // A caller cancellation is final: never issue a retry for an aborted request.
        if (request.signal.aborted) {
            return undefined;
        }

        // Determine buffer interval — prefer the response header when available.
        let bufferInterval = this.#config.retryBufferInterval ?? 0;

        if (this.#config.retryHeader && responseError?.headers) {
            const headerValue = responseError.headers.get(this.#config.retryHeader);
            if (headerValue !== null) {
                // Retry-After is either delay-seconds or an HTTP-date
                // (RFC 9110 §10.2.3); parseInt only understood the former.
                const seconds = Number(headerValue);
                if (Number.isFinite(seconds)) {
                    if (seconds >= 1 && seconds <= 120) {
                        bufferInterval = seconds;
                    }
                } else {
                    const at = Date.parse(headerValue);
                    if (!Number.isNaN(at)) {
                        const waitSeconds = Math.ceil(Math.max(0, at - Date.now()) / 1000);
                        if (waitSeconds >= 1 && waitSeconds <= 120) {
                            bufferInterval = waitSeconds;
                        }
                    }
                }
            }
        }

        return new Promise<Response>((resolve, reject) => {
            const signal = request.signal;
            let timer: ReturnType<typeof setTimeout> | undefined;

            // An abort during the backoff window cancels the pending retry and
            // resolves with the same abort outcome the fetch phase produces —
            // never a rejection/unhandled rejection.
            const settleAbort = (reason: unknown): void => {
                clearTimeout(timer);
                // DOMException (the usual abort reason) is Error-shaped but not
                // always an Error instance across runtimes.
                const abortError =
                    isError(reason) ||
                    (typeof reason === 'object' &&
                        reason !== null &&
                        typeof (reason as { message?: unknown }).message === 'string')
                        ? (reason as Error)
                        : new DOMException('The operation was aborted.', 'AbortError');
                resolve(new ResponseError(undefined, abortError, { aborted: true }));
            };
            const onAbort = (): void => settleAbort(signal.reason);

            if (signal.aborted) {
                onAbort();
                return;
            }
            signal.addEventListener('abort', onAbort, { once: true });

            timer = setTimeout(async () => {
                signal.removeEventListener('abort', onAbort);
                if (signal.aborted) {
                    settleAbort(signal.reason);
                    return;
                }
                try {
                    // Rebuild from the undisturbed clone captured in
                    // preRequest — the live request's body was already read
                    // by the failed attempt, so cloning it here would throw.
                    const retryInit: RetryInit & { duplex?: 'half' } = {
                        method: base.method as RetryInit['method'],
                        headers: new Headers(base.headers),
                        body: base.body,
                        // Node's fetch refuses to send a ReadableStream body
                        // (the clone's) without an explicit half-duplex mode.
                        duplex: base.body !== null ? 'half' : undefined,
                        mode: base.mode,
                        credentials: base.credentials,
                        cache: base.cache,
                        redirect: base.redirect,
                        referrer: base.referrer,
                        referrerPolicy: base.referrerPolicy,
                        integrity: base.integrity,
                        // Forward the caller's signal so cancellation is
                        // honored across the retry as well.
                        signal,
                    };
                    // Reason for the cast: the symbol key is internal to this module.
                    const seeded = retryInit as RetrySettings;
                    seeded[RETRY_ATTEMPT] = currentAttempt + 1;

                    const response = await http.request(base.url, retryInit);
                    resolve(response);
                } catch (retryError) {
                    if (
                        signal.aborted ||
                        (retryError instanceof Error && retryError.name === 'AbortError') ||
                        isAbortError(retryError)
                    ) {
                        settleAbort(retryError);
                    } else {
                        reject(retryError);
                    }
                }
            }, bufferInterval * 1000);
            // Never keep the process alive for a pending backoff window.
            timer.unref?.();
        });
    }

    /**
     * Returns `true` when the given status code should trigger a retry.
     *
     * @param statusCode - The HTTP status code to evaluate.
     */
    #shouldRetryStatus(statusCode: number): boolean {
        const statuses = this.#config.retryStatusCodes ?? RETRYABLE_STATUS_CODES;
        if (statuses.length === 0) {
            return true;
        }
        return statuses.includes(statusCode);
    }

    /**
     * Returns `true` when the given method should trigger a retry.
     *
     * @param method - The HTTP method to evaluate.
     */
    #shouldRetryMethod(method: string): boolean {
        const methods = this.#config.retryMethods ?? IDEMPOTENT_METHODS;
        if (methods.length === 0) {
            return true;
        }
        return methods.includes(method.toUpperCase() as HTTPMethod);
    }
}
