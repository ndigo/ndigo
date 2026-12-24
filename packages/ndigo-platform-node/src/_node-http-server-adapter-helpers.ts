/**
 * Internal helpers for the Node HTTP server adapter: URL building, cookie
 * parsing, and header-limit enforcement.
 */
import { IncomingMessage } from 'node:http';
import { HTTPHeaders, ProblemTypes, ResponseStatuses } from '@ndigo/http';
import { RequestLimitError } from './http-request-limits';
import { parseCookies } from './cookie-parser';
import type { ResolvedHTTPRequestLimits } from './http-request-limits';

/**
 * Builds the request URL, rejecting malformed `Host` headers with `400`.
 */
export function buildUrl(req: IncomingMessage): URL {
    const host = HTTPHeaders.HOST.get(req.headers);
    const url = req.url ?? '/';
    try {
        return new URL(url, `http://${host ?? 'localhost'}`);
    } catch {
        throw new RequestLimitError(
            ResponseStatuses.BAD_REQUEST,
            ProblemTypes.malformedUrl,
            `Malformed request URL: ${url}`
        );
    }
}

/**
 * Parses the request's `Cookie` header under the parser's bounds,
 * re-classifying a bound violation (`RangeError` past 50 entries or
 * 4 KiB values) as the same `431` {@link RequestLimitError} the
 * header-size check produces — never a generic 500.
 */
export function parseRequestCookies(req: IncomingMessage): Record<string, string> {
    try {
        return parseCookies(HTTPHeaders.COOKIE.get(req.headers) ?? undefined);
    } catch (error) {
        if (error instanceof RangeError) {
            throw new RequestLimitError(
                ResponseStatuses.REQUEST_HEADER_FIELDS_TOO_LARGE,
                ProblemTypes.headersTooLarge,
                'Cookie header exceeds the configured limit'
            );
        }
        throw error;
    }
}

export function assertHeaderLimits(req: IncomingMessage, limits: ResolvedHTTPRequestLimits): void {
    const rawHeaders = req.rawHeaders;
    let cookieBytes = 0;
    const rawHeadersLength = rawHeaders.length;
    for (let index = 0; index < rawHeadersLength; index += 2) {
        if (rawHeaders[index].toLowerCase() === 'cookie') {
            cookieBytes += Buffer.byteLength(rawHeaders[index + 1] ?? '', 'utf-8');
        }
    }
    if (cookieBytes > limits.maxHeaderBytes) {
        throw new RequestLimitError(
            ResponseStatuses.REQUEST_HEADER_FIELDS_TOO_LARGE,
            ProblemTypes.headersTooLarge,
            'Cookie header exceeds the configured limit'
        );
    }
}

/**
 * Streams the body with a hard byte cap enforced *inside* the loop:
 * reading stops at the limit, so a client streaming past `maxBodyBytes`
 * is cut off immediately (memory stays bounded) and gets `413` while the
 * socket is still writable. `408` when the client stalls. The stream is
 * not destroyed on overflow — a destroyed request cannot deliver the
 * `413` response to the client (verified), and the socket is simply
 * discarded once the response is flushed, so no further garbage is read.
 */

export async function readRequestBody(req: IncomingMessage, limits: ResolvedHTTPRequestLimits): Promise<Buffer> {
    return new Promise<Buffer>((resolve, reject) => {
        const chunks: Buffer[] = [];
        let received = 0;
        let settled = false;

        const settleError = (error: unknown): void => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(error);
        };

        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            req.destroy();
            reject(
                new RequestLimitError(
                    ResponseStatuses.REQUEST_TIMEOUT,
                    ProblemTypes.requestTimeout,
                    'Request body timed out'
                )
            );
        }, limits.requestTimeoutMs);
        timer.unref?.();

        const onAbort = (): void =>
            settleError(
                new RequestLimitError(
                    ResponseStatuses.BAD_REQUEST,
                    ProblemTypes.requestAborted,
                    'Request aborted before completion'
                )
            );
        req.once('aborted', onAbort);

        void (async () => {
            try {
                for await (const chunk of req) {
                    const bytes = (chunk as Buffer).byteLength;
                    if (received + bytes > limits.maxBodyBytes) {
                        // Over the cap: stop reading now, respond 413,
                        // and let the response flush on the still-alive
                        // socket. Remaining body bytes are discarded by
                        // the server when the response completes without
                        // ever being buffered here.
                        settleError(
                            new RequestLimitError(
                                ResponseStatuses.PAYLOAD_TOO_LARGE,
                                ProblemTypes.payloadTooLarge,
                                'Request body exceeds the configured limit'
                            )
                        );
                        return;
                    }
                    received += bytes;
                    chunks.push(chunk as Buffer);
                }
                if (!settled) {
                    settled = true;
                    clearTimeout(timer);
                    resolve(Buffer.concat(chunks));
                }
            } catch (error) {
                settleError(error);
            }
        })();

        req.once('close', () => {
            if (!settled && req.errored) onAbort();
        });
    });
}
