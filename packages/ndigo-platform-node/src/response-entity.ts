/**
 * `ResponseEntity` — rich HTTP response wrapper for Node.js handlers.
 */
import { ResponseHeaders, ResponseStatus, ResponseStatuses } from '@ndigo/http';

/**
 * A response with an explicit HTTP status, headers, and body.
 *
 * @example
 * ```ts
 * import { ResponseEntity } from '@ndigo/platform-node';
 *
 * const entity = ResponseEntity.created({ id: 7 });
 *
 * console.log(entity.status.code); // 201
 * console.log(entity.body); // { id: 7 }
 * ```
 */
export class ResponseEntity<T = unknown> {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "ResponseEntity".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object ResponseEntity]"
     */
    get [Symbol.toStringTag](): string {
        return 'ResponseEntity';
    }

    /**
     * The response body.
     */
    readonly body: T;
    /**
     * The HTTP status.
     */
    readonly status: ResponseStatus;
    /**
     * Response headers, keyed by header name.
     */
    readonly headers: ResponseHeaders;

    /**
     * Creates a response entity.
     *
     * @param body - The response body.
     * @param status - The HTTP status.
     * @param headers - Response headers.
     */
    constructor(body: T, status: ResponseStatus, headers: ResponseHeaders = {}) {
        this.body = body;
        this.status = status;
        this.headers = headers;
    }

    /**
     * Creates a `303 See Other` redirect — the post/redirect/get answer after
     * a successful form post (the browser follows with a `GET`).
     *
     * @param location - The URL to send the client to.
     * @param headers - Additional response headers.
     * @returns The redirect response.
     */
    static seeOther(location: string, headers: ResponseHeaders = {}): ResponseEntity<void> {
        return new ResponseEntity(undefined, ResponseStatuses.SEE_OTHER, { Location: location, ...headers });
    }

    /**
     * Creates a redirect with an explicit status (default `302 Found`).
     *
     * @param location - The URL to send the client to.
     * @param status - The redirect status (e.g. `ResponseStatuses.TEMPORARY_REDIRECT`).
     * @param headers - Additional response headers.
     * @returns The redirect response.
     */
    static redirect(
        location: string,
        status: ResponseStatus = ResponseStatuses.FOUND,
        headers: ResponseHeaders = {}
    ): ResponseEntity<void> {
        return new ResponseEntity(undefined, status, { Location: location, ...headers });
    }

    /**
     * Creates a `200 OK` response.
     *
     * @param body - The response body.
     * @param headers - Response headers.
     * @returns The response entity.
     */
    static ok<T>(body: T, headers: ResponseHeaders = {}): ResponseEntity<T> {
        return new ResponseEntity(body, ResponseStatuses.OK, headers);
    }

    /**
     * Creates a `201 Created` response.
     *
     * @param body - The response body.
     * @param headers - Response headers.
     * @returns The response entity.
     */
    static created<T>(body: T, headers: ResponseHeaders = {}): ResponseEntity<T> {
        return new ResponseEntity(body, ResponseStatuses.CREATED, headers);
    }

    /**
     * Creates a `202 Accepted` response.
     *
     * @param body - The optional response body.
     * @param headers - Response headers.
     * @returns The response entity.
     */
    static accepted<T>(body?: T, headers: ResponseHeaders = {}): ResponseEntity<T | undefined> {
        return new ResponseEntity(body, ResponseStatuses.ACCEPTED, headers);
    }

    /**
     * Creates a `204 No Content` response.
     *
     * @param headers - Response headers.
     * @returns The response entity.
     */
    static noContent(headers: ResponseHeaders = {}): ResponseEntity<void> {
        return new ResponseEntity(undefined, ResponseStatuses.NO_CONTENT, headers);
    }

    /**
     * Creates a `404 Not Found` response.
     *
     * @param headers - Response headers.
     * @returns The response entity.
     */
    static notFound(headers: ResponseHeaders = {}): ResponseEntity<void> {
        return new ResponseEntity(undefined, ResponseStatuses.NOT_FOUND, headers);
    }

    /**
     * Creates a `400 Bad Request` response.
     *
     * @param body - The optional response body.
     * @param headers - Response headers.
     * @returns The response entity.
     */
    static badRequest<T = unknown>(body?: T, headers: ResponseHeaders = {}): ResponseEntity<T | undefined> {
        return new ResponseEntity(body, ResponseStatuses.BAD_REQUEST, headers);
    }

    /**
     * Creates a `401 Unauthorized` response.
     *
     * @param body - The optional response body.
     * @param headers - Response headers.
     * @returns The response entity.
     */
    static unauthorized<T = unknown>(body?: T, headers: ResponseHeaders = {}): ResponseEntity<T | undefined> {
        return new ResponseEntity(body, ResponseStatuses.UNAUTHORIZED, headers);
    }

    /**
     * Creates a `403 Forbidden` response.
     *
     * @param body - The optional response body.
     * @param headers - Response headers.
     * @returns The response entity.
     */
    static forbidden<T = unknown>(body?: T, headers: ResponseHeaders = {}): ResponseEntity<T | undefined> {
        return new ResponseEntity(body, ResponseStatuses.FORBIDDEN, headers);
    }

    /**
     * Creates a `405 Method Not Allowed` response.
     *
     * @param body - The optional response body.
     * @param headers - Response headers.
     * @returns The response entity.
     */
    static methodNotAllowed<T = unknown>(body?: T, headers: ResponseHeaders = {}): ResponseEntity<T | undefined> {
        return new ResponseEntity(body, ResponseStatuses.METHOD_NOT_ALLOWED, headers);
    }

    /**
     * Creates a `406 Not Acceptable` response.
     *
     * @param body - The optional response body.
     * @param headers - Response headers.
     * @returns The response entity.
     */
    static notAcceptable<T = unknown>(body?: T, headers: ResponseHeaders = {}): ResponseEntity<T | undefined> {
        return new ResponseEntity(body, ResponseStatuses.NOT_ACCEPTABLE, headers);
    }

    /**
     * Creates a `415 Unsupported Media Type` response.
     *
     * @param body - The optional response body.
     * @param headers - Response headers.
     * @returns The response entity.
     */
    static unsupportedMediaType<T = unknown>(body?: T, headers: ResponseHeaders = {}): ResponseEntity<T | undefined> {
        return new ResponseEntity(body, ResponseStatuses.UNSUPPORTED_MEDIA_TYPE, headers);
    }

    /**
     * Creates a `422 Unprocessable Entity` response (schema validation failures).
     *
     * @param body - The optional response body.
     * @param headers - Response headers.
     * @returns The response entity.
     */
    static unprocessableEntity<T = unknown>(body?: T, headers: ResponseHeaders = {}): ResponseEntity<T | undefined> {
        return new ResponseEntity(body, ResponseStatuses.UNPROCESSABLE_ENTITY, headers);
    }

    /**
     * Creates a `429 Too Many Requests` response.
     *
     * @param body - The optional response body.
     * @param headers - Response headers.
     * @returns The response entity.
     */
    static tooManyRequests<T = unknown>(body?: T, headers: ResponseHeaders = {}): ResponseEntity<T | undefined> {
        return new ResponseEntity(body, ResponseStatuses.TOO_MANY_REQUESTS, headers);
    }

    /**
     * Creates a `503 Service Unavailable` response.
     *
     * @param body - The optional response body.
     * @param headers - Response headers.
     * @returns The response entity.
     */
    static serviceUnavailable<T = unknown>(body?: T, headers: ResponseHeaders = {}): ResponseEntity<T | undefined> {
        return new ResponseEntity(body, ResponseStatuses.SERVICE_UNAVAILABLE, headers);
    }

    /**
     * Creates a `500 Internal Server Error` response.
     *
     * @param body - The optional response body.
     * @param headers - Response headers.
     * @returns The response entity.
     */
    static internalServerError<T = unknown>(body?: T, headers: ResponseHeaders = {}): ResponseEntity<T | undefined> {
        return new ResponseEntity(body, ResponseStatuses.INTERNAL_SERVER_ERROR, headers);
    }
}

/**
 * Type guard that checks whether a value is a `ResponseEntity`.
 *
 * @param value - The value to test.
 * @returns `true` when the value is a `ResponseEntity` instance.
 *
 * @example
 * ```ts
 * isResponseEntity();
 * ```
 */
export function isResponseEntity(value: unknown): value is ResponseEntity<unknown> {
    return value instanceof ResponseEntity;
}
