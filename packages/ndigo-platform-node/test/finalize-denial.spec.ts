/**
 */
// @vitest-environment node
import { describe, test, expect, vi } from 'vitest';
import { finalizeInterceptorDenial, type DenialResponseWriter } from '../src/finalize-denial';

/**
 * PLN-F5: a denial finalized after headers were flushed cannot write a status
 * line — `writeHead` would throw `ERR_HTTP_HEADERS_SENT`. The socket must be
 * destroyed instead.
 */
/** Captures the status, headers, and JSON body written to a denial writer. */
function capture() {
    let status: number | undefined;
    let headers: Record<string, string | string[]> | undefined;
    let body: string | undefined;
    const res: DenialResponseWriter = {
        writableEnded: false,
        destroyed: false,
        writeHead(code, writtenHeaders) {
            status = code;
            headers = writtenHeaders;
        },
        end(chunk) {
            body = typeof chunk === 'string' ? chunk : undefined;
        },
    };
    return {
        res,
        status: () => status,
        headers: () => headers,
        json: () => JSON.parse(body ?? 'null') as Record<string, unknown>,
    };
}

describe('finalizeInterceptorDenial', () => {
    test('writes the problem document when headers have not been sent', () => {
        const res: DenialResponseWriter = {
            writableEnded: false,
            destroyed: false,
            writeHead: vi.fn(),
            end: vi.fn(),
        };

        finalizeInterceptorDenial(res, { statusCode: 403 });

        expect(res.writeHead).toHaveBeenCalledWith(
            403,
            expect.objectContaining({ 'Content-Type': 'application/problem+json' })
        );
        expect(res.end).toHaveBeenCalled();
    });

    test('folds a custom body into the 401 problem document and keeps WWW-Authenticate: Bearer', () => {
        const captured = capture();

        finalizeInterceptorDenial(captured.res, {
            statusCode: 401,
            body: { error: 'management access denied', detail: 'token expired' },
        });

        expect(captured.status()).toBe(401);
        expect(captured.headers()?.['WWW-Authenticate']).toBe('Bearer');
        expect(captured.json()).toEqual({
            type: 'urn:ndigo:unauthorized',
            title: 'Unauthorized',
            status: 401,
            error: 'management access denied',
            detail: 'token expired',
        });
    });

    test('uses a custom or omitted WWW-Authenticate challenge on 401', () => {
        const custom = capture();
        finalizeInterceptorDenial(custom.res, { statusCode: 401, wwwAuthenticate: 'Cookie' });
        expect(custom.status()).toBe(401);
        expect(custom.headers()?.['WWW-Authenticate']).toBe('Cookie');

        const omitted = capture();
        finalizeInterceptorDenial(omitted.res, { statusCode: 401, wwwAuthenticate: null });
        expect(omitted.status()).toBe(401);
        expect(omitted.headers()).not.toHaveProperty('WWW-Authenticate');
        expect(omitted.json()).toMatchObject({ type: 'urn:ndigo:unauthorized', status: 401 });
    });

    test('a 403 body appears, while canonical problem fields stay framework-owned', () => {
        const captured = capture();

        finalizeInterceptorDenial(captured.res, {
            statusCode: 403,
            body: { error: 'not allowed', title: 'custom title', status: 200, type: 'urn:custom' },
        });

        expect(captured.status()).toBe(403);
        expect(captured.json()).toEqual({
            type: 'urn:ndigo:forbidden',
            title: 'Forbidden',
            status: 403,
            error: 'not allowed',
        });
    });

    test('another 4xx body folds into the about:blank problem at the denial status', () => {
        const captured = capture();

        finalizeInterceptorDenial(captured.res, {
            statusCode: 404,
            body: { error: 'gate closed', detail: 'feature disabled' },
        });

        expect(captured.status()).toBe(404);
        expect(captured.json()).toEqual({
            status: 404,
            title: 'Not Found',
            error: 'gate closed',
            detail: 'feature disabled',
        });
    });

    test('destroys an already-streaming response instead of throwing after headers', () => {
        const destroy = vi.fn();
        const res: DenialResponseWriter = {
            writableEnded: false,
            destroyed: false,
            headersSent: true,
            writeHead: vi.fn(),
            end: vi.fn(),
            destroy,
        };

        finalizeInterceptorDenial(res, { statusCode: 403 });

        expect(destroy).toHaveBeenCalledTimes(1);
        expect(res.writeHead).not.toHaveBeenCalled();
        expect(res.end).not.toHaveBeenCalled();
    });

    test('leaves an already-ended response alone', () => {
        const destroy = vi.fn();
        const res: DenialResponseWriter = {
            writableEnded: true,
            destroyed: false,
            writeHead: vi.fn(),
            end: vi.fn(),
            destroy,
        };

        finalizeInterceptorDenial(res, { statusCode: 403 });

        expect(destroy).not.toHaveBeenCalled();
        expect(res.writeHead).not.toHaveBeenCalled();
    });
});
