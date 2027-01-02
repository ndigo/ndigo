/**
 * Response-shaped error for failed HTTP calls.
 */
import { FrameworkError } from '@ndigo/core';
import { IM_A_TEAPOT } from './response-statuses';
import { is } from '@ndigo/util/types';
import { likeResponse } from './like-response';

const { defineProperty } = Reflect,
    isError = is(Error) as (value: unknown) => value is Error;

/**
 * Error-shaped value: an `Error` or a cross-realm/DOM `DOMException`, which
 * carries `name`/`message` but fails `instanceof Error` in some runtimes (jsdom).
 */
const isErrorLike = (value: unknown): value is Error =>
    isError(value) ||
    (typeof value === 'object' &&
        value !== null &&
        typeof (value as { name?: unknown }).name === 'string' &&
        typeof (value as { message?: unknown }).message === 'string');

/**
 * Optional classification overrides for {@link ResponseError}.
 *
 * @example
 * ```ts
 * const options: ResponseErrorOptions = { aborted: true };
 * ```
 */
export interface ResponseErrorOptions {
    /**
     * Mark the failure as a caller-initiated abort. Caller aborts are a
     * distinct outcome from a network transport failure even though both lack
     * a server response.
     */
    aborted?: boolean;
}

/**
 * Error wrapper that also exposes the `Response` interface.
 *
 * It preserves the original response when possible so callers can inspect the
 * failed payload without losing fetch semantics.
 *
 * @example
 * ```ts
 * import { ResponseError } from '@ndigo/http';
 *
 * const response = new Response('{"error":"missing"}', { status: 404, statusText: 'Not Found' });
 * const error = new ResponseError(response, 'User not found');
 *
 * console.log(error.message); // 'User not found'
 * console.log(error.status); // 404
 * console.log(error instanceof Error); // true
 * ```
 */
export class ResponseError extends FrameworkError implements Error, Response {
    #originalError: Error;
    #response: Response;
    #transport: boolean;
    #aborted: boolean;
    /** Cached buffer for multiple body reads (body can only be read once). */
    #bodyBuffer: ArrayBuffer | null = null;

    /** The response body stream. */
    declare body: ReadableStream<Uint8Array<ArrayBuffer>>;
    /** Whether the body has been read. */
    declare bodyUsed: boolean;
    /** The response headers. */
    declare headers: Headers;
    /** The error name. */
    declare name: string;
    /** The error message. */
    declare message: string;
    /** Whether the response was successful. */
    declare ok: boolean;
    /** Whether the response was redirected. */
    declare redirected: boolean;
    /** The error stack. */
    declare stack?: string;
    /** The HTTP status code. */
    declare status: number;
    /** The HTTP status text. */
    declare statusText: string;
    /** The response type. */
    declare type: ResponseType;
    /** The response URL. */
    declare url: string;

    get [Symbol.toStringTag](): string {
        return 'ResponseError';
    }

    /**
     * Whether the failure happened before any HTTP response existed: a dead
     * host, refused connection, or DNS failure.
     *
     * When `true`, `status`/`statusText`/`headers` describe a placeholder
     * (`418` / `I'm a teapot`) and MUST NOT be classified as a real server
     * answer. When `false`, the wrapped response is the server's own.
     */
    get transport(): boolean {
        return this.#transport;
    }

    /**
     * Whether the failure is a caller-initiated abort (the request's
     * `AbortSignal` fired) rather than a server answer or a network failure.
     *
     * Aborts are never retried; check this property (or {@link isAbortError})
     * before classifying a response with {@link isTransportError}. A timeout
     * produced by `TimeoutHTTPInterceptor` is a `408` response, not an abort.
     */
    get aborted(): boolean {
        return this.#aborted;
    }

    /**
     * Wraps a response with a message or error.
     *
     * @param response - The response to expose.
     * @param message - The error message to use.
     * @param options - Classification overrides.
     */
    constructor(response?: Response, message?: string, options?: ResponseErrorOptions);
    /**
     * Wraps a response with a message or error.
     *
     * @param response - The response to expose.
     * @param error - The original error.
     * @param options - Classification overrides.
     */
    constructor(response?: Response, error?: Error, options?: ResponseErrorOptions);
    constructor(
        response: Response | null = null,
        messageOrError: string | Error = 'Invalid response',
        options: ResponseErrorOptions = {}
    ) {
        const thrown = isErrorLike(messageOrError);
        const originalError = thrown ? messageOrError : new Error(String(messageOrError));
        super(thrown ? messageOrError.message : String(messageOrError), { cause: originalError });
        this.stack = thrown ? messageOrError.stack : '';

        this.#originalError = originalError;

        const hasResponse = likeResponse(response);
        this.#transport = !hasResponse;
        // An AbortError with no server response is a caller abort; a response
        // (e.g. a 408 timeout) keeps its own classification unless overridden.
        this.#aborted = options.aborted === true || (this.#transport && originalError.name === 'AbortError');
        this.#response = hasResponse ? response : IM_A_TEAPOT.createResponse('');

        defineProperty(this, 'body', {
            get: () => this.#response.body,
            configurable: true,
            enumerable: true,
        });
        defineProperty(this, 'bodyUsed', {
            get: () => this.#response.bodyUsed,
            configurable: true,
            enumerable: true,
        });
        defineProperty(this, 'headers', {
            get: () => this.#response.headers,
            configurable: true,
            enumerable: true,
        });
        defineProperty(this, 'ok', {
            get: () => this.#response.ok,
            configurable: true,
            enumerable: true,
        });
        defineProperty(this, 'redirected', {
            get: () => this.#response.redirected,
            configurable: true,
            enumerable: true,
        });
        defineProperty(this, 'status', {
            get: () => this.#response.status,
            configurable: true,
            enumerable: true,
        });
        defineProperty(this, 'statusText', {
            get: () => this.#response.statusText,
            configurable: true,
            enumerable: true,
        });
        defineProperty(this, 'type', {
            get: () => 'error',
            configurable: true,
            enumerable: true,
        });
        defineProperty(this, 'url', {
            get: () => this.#response.url,
            configurable: true,
            enumerable: true,
        });
    }

    /**
     * Creates a copy of the wrapped response error.
     *
     * @returns A cloned `ResponseError`.
     */
    clone(): Response {
        const error = isError(this.#originalError) ? this.#originalError : new Error(this.message),
            response = this.#response.clone();
        error.stack = this.stack;
        error.name = this.name;
        return new ResponseError(response, error, { aborted: this.#aborted });
    }

    /**
     * Reads the wrapped response as an `ArrayBuffer`.
     *
     * @returns A promise for the response bytes.
     */
    arrayBuffer(): Promise<ArrayBuffer> {
        if (this.#bodyBuffer !== null) return Promise.resolve(this.#bodyBuffer);
        return this.#response.arrayBuffer().then((buf) => {
            this.#bodyBuffer = buf;
            return buf;
        });
    }

    /**
     * Reads the wrapped response as a `Blob`.
     *
     * @returns A promise for the response blob.
     */
    blob(): Promise<Blob> {
        if (this.#bodyBuffer !== null) return Promise.resolve(new Blob([this.#bodyBuffer]));
        return this.#response.blob().then((blob) => {
            return blob.arrayBuffer().then((buf) => {
                this.#bodyBuffer = buf;
                return blob;
            });
        });
    }

    /**
     * Reads the wrapped response as `FormData`.
     *
     * @returns A promise for the response form data.
     */
    formData(): Promise<FormData> {
        // Route through the cached buffer (like text()/arrayBuffer()) so a
        // prior read does not break the documented multi-read contract
        // (HTT-REV-016). The content type/boundary come from the headers.
        if (this.#bodyBuffer !== null) {
            return new Response(this.#bodyBuffer, { headers: this.headers }).formData();
        }
        return this.#response.arrayBuffer().then((buffer) => {
            this.#bodyBuffer = buffer;
            return new Response(buffer, { headers: this.headers }).formData();
        });
    }

    /**
     * Reads the wrapped response as JSON.
     *
     * @returns A promise for the parsed JSON value.
     */
    json(): Promise<unknown> {
        if (this.#bodyBuffer !== null) {
            return Promise.resolve(JSON.parse(new TextDecoder().decode(this.#bodyBuffer)));
        }
        return this.#response.json();
    }

    /**
     * Reads the wrapped response as text.
     *
     * @returns A promise for the response text.
     */
    text(): Promise<string> {
        if (this.#bodyBuffer !== null) return Promise.resolve(new TextDecoder().decode(this.#bodyBuffer));
        return this.#response.text().then((text) => {
            this.#bodyBuffer = new TextEncoder().encode(text).buffer;
            return text;
        });
    }

    /**
     * Reads the wrapped response as bytes.
     *
     * @returns A promise for the response bytes.
     */
    bytes(): Promise<Uint8Array<ArrayBuffer>> {
        if (this.#bodyBuffer !== null) return Promise.resolve(new Uint8Array(this.#bodyBuffer));
        return this.#response.bytes().then((bytes) => {
            this.#bodyBuffer = bytes.buffer;
            return bytes;
        });
    }
}

/**
 * Tests whether a value is a transport failure: a {@link ResponseError} that
 * never received an HTTP response. Caller aborts also have no response but
 * are excluded here — classify them with {@link isAbortError} instead.
 *
 * Classify with this instead of the placeholder `status`, so a dead upstream
 * is not reported as a real `418`.
 *
 * @param value - The caught value.
 * @returns `true` for a transport-level {@link ResponseError}.
 *
 * @example
 * ```ts
 * import { isTransportError } from '@ndigo/http';
 *
 * declare const client: { get(path: string): Promise<unknown> };
 * try {
 *     await client.get('/health');
 * } catch (error) {
 *     if (isTransportError(error)) {
 *         console.log('unreachable', error.cause);
 *     }
 * }
 * ```
 */
export function isTransportError(value: unknown): value is ResponseError {
    return value instanceof ResponseError && value.transport && !value.aborted;
}

/**
 * Tests whether a value is a caller-initiated abort outcome: a
 * {@link ResponseError} whose request signal was aborted.
 *
 * Aborts resolve with this error in both the fetch and retry-backoff phases;
 * they are never retried and are distinct from transport failures
 * ({@link isTransportError}) and timeout `408` responses.
 *
 * @param value - The caught value.
 * @returns `true` for an aborted {@link ResponseError}.
 *
 * @example
 * ```ts
 * import { isAbortError, ResponseError } from '@ndigo/http';
 *
 * const result: Response = new ResponseError(undefined, new DOMException('aborted', 'AbortError'));
 * console.log(isAbortError(result)); // true
 * ```
 */
export function isAbortError(value: unknown): value is ResponseError {
    return value instanceof ResponseError && value.aborted;
}
