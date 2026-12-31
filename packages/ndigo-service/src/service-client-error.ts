/**
 * Service-client failures: transport, HTTP status, and response schema.
 */
import { IllegalStateError } from '@ndigo/core';

/**
 * Which layer failed a service call: the connection, the server's status, or
 * the response payload.
 */
export type ServiceClientFailure = 'transport' | 'status' | 'schema';

/**
 * A failed service-client call, classified.
 *
 * Extends `IllegalStateError` so existing `instanceof IllegalStateError`
 * handling keeps working; `failure` (and `status` for a server answer) tells
 * the layers apart without inspecting the message.
 *
 * @example
 * ```ts
 * import { ServiceClientError } from '@ndigo/service';
 *
 * declare const client: { getProfile(id: number): Promise<unknown> };
 * try {
 *     await client.getProfile(1);
 * } catch (error) {
 *     if (error instanceof ServiceClientError && error.failure === 'transport') {
 *         // the host is unreachable, not the payload malformed
 *     }
 * }
 * ```
 */
export class ServiceClientError extends IllegalStateError {
    /** The service name the call targeted. */
    readonly service: string;
    /** The failing layer. */
    readonly failure: ServiceClientFailure;
    /** The HTTP status, for a `status` failure. */
    readonly status?: number;

    /**
     * Creates the error.
     *
     * @param service - The service name.
     * @param failure - The failing layer.
     * @param message - The failure detail, appended to the service name.
     * @param init - Optional status and cause.
     */
    constructor(
        service: string,
        failure: ServiceClientFailure,
        message: string,
        init: { status?: number; cause?: unknown } = {}
    ) {
        super(`Service '${service}' ${message}`, init.cause === undefined ? undefined : { cause: init.cause });
        this.name = 'ServiceClientError';
        this.service = service;
        this.failure = failure;
        if (init.status !== undefined) this.status = init.status;
    }
}
