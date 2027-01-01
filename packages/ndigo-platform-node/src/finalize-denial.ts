/**
 * Interceptor-denial finalization shared by the live Node adapter and the
 * in-process MockHTTP client (IN-1): a denial recorded on the route by a
 * guard's `preHandle` produces the identical deterministic response whether
 * the request arrives over a socket or through the mock dispatcher.
 */
import type { InterceptorDenial } from '@ndigo/dispatcher';
import { HTTPHeaders, ResponseStatus } from '@ndigo/http';
import { getLogger } from '@ndigo/log';
import { ProblemTypes } from '@ndigo/http';
import { writeProblem, type ProblemResponseWriter } from './problem-details';

const logger = getLogger('ndigo-platform-node:finalize-denial');

/**
 * Minimal response writer accepted by {@link finalizeInterceptorDenial} —
 * compatible with Node's `ServerResponse` and the in-memory MockHTTP sink.
 * `writableEnded`/`destroyed` are optional so a sink that models its own
 * completion (MockHTTP's `ResponseSink`) is still accepted.
 *
 * @example
 * ```ts
 * const value = {} as DenialResponseWriter;
 * ```
 */
export interface DenialResponseWriter extends ProblemResponseWriter {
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
 * Finalizes an interceptor denial. A `401` denial carries
 * `WWW-Authenticate: Bearer` (RFC 9110 §15.5.2) unless
 * `denial.wwwAuthenticate` overrides the challenge or sets it to `null` to
 * omit the header (cookie-session routes); `401`/`403` are problem documents
 * with registered types; other `4xx/5xx` denials are an about:blank problem
 * at the given status; a status `<= 399` (CORS preflight `204`, browser
 * redirects) writes headers with no body.
 * `denial.body` is folded into the problem document: its fields become
 * problem members/extension members while the status and a known status
 * `title` (and the registered `type` on `401`/`403`) stay framework-owned —
 * never internal detail such as stack traces.
 * An already-finalized response (`writableEnded`/`destroyed`) is left alone;
 * one whose headers were already flushed cannot carry a status line, so its
 * socket is destroyed rather than attempting `writeHead`.
 *
 * @param res - The response writer (ServerResponse or MockHTTP sink).
 * @param denial - The denial recorded on the route.
 *
 * @example
 * ```ts
 * finalizeInterceptorDenial();
 * ```
 */
export function finalizeInterceptorDenial(res: DenialResponseWriter, denial: InterceptorDenial): void {
    if (res.writableEnded || res.destroyed) return;
    if (res.headersSent) {
        // A denial finalized after headers were flushed cannot set a status
        // line: `writeHead` would throw ERR_HTTP_HEADERS_SENT and escape as an
        // unhandled rejection (PLN-F5). Abort the streaming response instead.
        logger.error(
            `interceptor denial after headers were sent (status ${denial.statusCode ?? 403}); destroying response`
        );
        res.destroy?.();
        return;
    }
    const statusCode = denial.statusCode ?? 403;
    if (denial.redirect) {
        res.writeHead(statusCode <= 399 ? 302 : statusCode, { [HTTPHeaders.LOCATION.name]: denial.redirect });
        res.end();
        return;
    }
    if (statusCode <= 399) {
        // CORS preflight (204): headers were set by the interceptor; no body.
        res.writeHead(statusCode, {});
        res.end();
        return;
    }
    const body = denial.body ?? {};
    if (statusCode === 401) {
        const challenge = denial.wwwAuthenticate === undefined ? 'Bearer' : denial.wwwAuthenticate;
        writeProblem(
            res,
            {
                ...body,
                type: ProblemTypes.unauthorized,
                title: 'Unauthorized',
                status: 401,
            },
            challenge === null ? {} : { [HTTPHeaders.WWW_AUTHENTICATE.name]: challenge }
        );
        return;
    }
    if (statusCode === 403) {
        writeProblem(res, {
            ...body,
            type: ProblemTypes.forbidden,
            title: 'Forbidden',
            status: 403,
        });
        return;
    }
    const statusText = ResponseStatus.for(statusCode)?.text;
    writeProblem(res, {
        ...body,
        status: statusCode,
        ...(statusText === undefined ? {} : { title: statusText }),
    });
}
