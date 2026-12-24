/**
 * Dispatch-error finalization shared by the live Node adapter and the
 * in-process MockHTTP client: a failure the dispatcher recorded on the route
 * (a handler, view-resolution, or render failure) produces the identical
 * deterministic problem document whether the request arrives over a socket or
 * through the mock dispatcher.
 */
import { toError } from '@ndigo/util';
import { likeClientProblem } from '@ndigo/core';
import { ProblemTypes } from '@ndigo/http';
import { getLogger } from '@ndigo/log';
import { writeProblem, type ProblemResponseWriter } from './problem-details';

const logger = getLogger('ndigo-platform-node:node-http-server-adapter');

/**
 * Minimal response writer accepted by {@link finalizeDispatchError} —
 * compatible with Node's `ServerResponse` and the in-memory MockHTTP sink.
 * `writableEnded`/`destroyed`/`headersSent`/`destroy` are optional so a sink
 * that models its own completion (MockHTTP's `ResponseSink`) is still accepted.
 *
 * @example
 * ```ts
 * const value = {} as ErrorResponseWriter;
 * ```
 */
export interface ErrorResponseWriter extends ProblemResponseWriter {
    /** `ServerResponse`: the response was fully finalized. */
    readonly writableEnded?: boolean;
    /** `ServerResponse`: the socket was destroyed. */
    readonly destroyed?: boolean;
    /** `ServerResponse`: the status line/headers were flushed. */
    readonly headersSent?: boolean;
    /** `ServerResponse`: abort an already-streaming response. */
    destroy?(): void;
}

/**
 * Central safe error response: maps a dispatch failure to a deterministic
 * problem document; everything else is a generic 500 with internal details
 * logged, never leaked to the client.
 *
 * - A client problem (`likeClientProblem`) renders at its own status with its
 *   `problemType` and detail.
 * - A `SyntaxError` is a `400` malformed body; a `URIError` a `400` malformed URL.
 * - Anything else is logged and becomes a `500` problem document.
 * - An already-finalized response is left alone; one whose headers were sent
 *   is destroyed rather than attempting to write a second status line.
 *
 * @param res - The response writer (ServerResponse or MockHTTP sink).
 * @param error - The recorded dispatch error.
 *
 * @example
 * ```ts
 * const dispatchError = getDispatchError(route);
 * if (dispatchError) {
 *     finalizeDispatchError(sink, dispatchError);
 * }
 * ```
 */
export function finalizeDispatchError(res: ErrorResponseWriter, error: unknown): void {
    if (res.writableEnded || res.destroyed) return;
    if (res.headersSent) {
        // The response already began streaming, so a problem document can
        // no longer be written: `writeHead` would throw
        // ERR_HTTP_HEADERS_SENT and escape as an unhandled rejection
        // (PLN-F5). A mid-stream failure is not a 500 candidate (PLN-F4) —
        // log and abort the socket so the client sees a closed connection,
        // never a hang.
        const streamMessage = toError(error).stack ?? toError(error).message;
        logger.error('dispatch failure after headers were sent; destroying response:', streamMessage);
        res.destroy?.();
        return;
    }
    if (likeClientProblem(error)) {
        // The error carries its own rendering contract: the exporter reads the
        // status, problem type, and detail structurally, so a duplicate package
        // copy or a serialized error still renders identically.
        writeProblem(res, {
            type: error.problemType,
            ...(error.problemStatus.text === undefined ? {} : { title: error.problemStatus.text }),
            status: error.problemStatus.code,
            detail: error.message,
        });
        return;
    }
    if (error instanceof SyntaxError) {
        writeProblem(res, {
            type: ProblemTypes.malformedBody,
            title: 'Bad Request',
            status: 400,
            detail: 'malformed_body',
        });
        return;
    }
    if (error instanceof URIError) {
        writeProblem(res, {
            type: ProblemTypes.malformedUrl,
            title: 'Bad Request',
            status: 400,
            detail: 'malformed_url',
        });
        return;
    }
    const message = toError(error).stack ?? toError(error).message;
    logger.error('dispatch failure:', message);
    writeProblem(res, {
        type: ProblemTypes.internalError,
        title: 'Internal Server Error',
        status: 500,
    });
}
