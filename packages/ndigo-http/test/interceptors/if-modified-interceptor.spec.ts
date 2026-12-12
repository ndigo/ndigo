/**
 */
import { describe, test, expect, beforeAll, beforeEach, afterEach, afterAll, vi } from 'vitest';
import { eTag, lastModified, server } from '../_worker';
import { HTTP } from '../../src/http';
import { IfModifiedInit, IfModifiedHTTPInterceptor } from '../../src/interceptors/if-modified-interceptor';

class TestIfModifiedInterceptor extends IfModifiedHTTPInterceptor {
    eTagSpy = vi.fn();
    lastModifiedSpy = vi.fn();

    constructor() {
        super();
    }

    preInit(url: URL, settings: IfModifiedInit) {
        const proceed = super.preInit(url, settings);
        const { headers } = settings;
        if (headers instanceof Headers) {
            if (headers.has('If-Modified-Since')) {
                expect(headers.get('If-Modified-Since')).toBe(lastModified);
                this.lastModifiedSpy();
            }
            if (headers.has('If-None-Match')) {
                expect(headers.get('If-None-Match')).toBe(eTag);
                this.eTagSpy();
            }
        }
        expect(proceed).toBe(true);
        return proceed;
    }

    postResponse(response: Response, settings: IfModifiedInit): Promise<void> {
        return super.postResponse(response, settings);
    }
}

describe('IfModifiedHTTPInterceptor', () => {
    let http: HTTP | undefined;

    beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));

    beforeEach(() => {
        http = new HTTP([new TestIfModifiedInterceptor()]);
    });

    afterEach(() => {
        http = undefined;
        server.resetHandlers();
    });

    afterAll(() => server.close());

    // Un-skipped (TST-C): the conditional-request round trip — first response caches
    // ETag/Last-Modified, the second sends If-None-Match/If-Modified-Since — passes
    // against the current interceptor and MSW 2.x; the skip was stale.
    test('it should handle modification headers', async () => {
        await http?.request('http://localhost/ifModified', { ifModified: true } as IfModifiedInit);
        await http?.request('http://localhost/ifModified', { ifModified: true } as IfModifiedInit);
        const testInterceptor = http?.interceptors[0] as TestIfModifiedInterceptor | undefined;
        expect(testInterceptor?.eTagSpy).toHaveBeenCalled();
        expect(testInterceptor?.lastModifiedSpy).toHaveBeenCalled();
    });

    test('it should not cache validators from an error response', async () => {
        const interceptor = new IfModifiedHTTPInterceptor();
        const okResponse = new Response(null, { status: 200, headers: { ETag: '"v1"' } });
        Object.defineProperty(okResponse, 'url', { value: 'https://api.example.com/orders' });
        await interceptor.postResponse(okResponse, { ifModified: true } as IfModifiedInit);

        const errorResponse = new Response(null, { status: 500, headers: { ETag: '"dead"' } });
        Object.defineProperty(errorResponse, 'url', { value: 'https://api.example.com/orders' });
        await interceptor.postResponse(errorResponse, { ifModified: true } as IfModifiedInit);

        const settings = { ifModified: true, headers: new Headers() } as IfModifiedInit;
        interceptor.preInit(new URL('https://api.example.com/orders'), settings);

        expect((settings.headers as Headers).get('If-None-Match')).toBe('"v1"');
    });

    test('it should replay validators for a canonicalized URL', async () => {
        const interceptor = new IfModifiedHTTPInterceptor();
        const response = new Response(null, { status: 200, headers: { ETag: '"v1"' } });
        // An explicit default port: the browser's Response.url may keep it,
        // while the request URL normalizes it away.
        Object.defineProperty(response, 'url', { value: 'https://api.example.com:443/orders' });
        await interceptor.postResponse(response, { ifModified: true } as IfModifiedInit);

        const settings = { ifModified: true, headers: new Headers() } as IfModifiedInit;
        interceptor.preInit(new URL('https://api.example.com/orders'), settings);

        expect((settings.headers as Headers).get('If-None-Match')).toBe('"v1"');
    });

    test('it should do nothing if turned off', async () => {
        await http?.request('http://localhost/ifModified', { ifModified: false } as IfModifiedInit);
        await http?.request('http://localhost/ifModified', { ifModified: false } as IfModifiedInit);
        const testInterceptor = http?.interceptors[0] as TestIfModifiedInterceptor | undefined;
        expect(testInterceptor?.eTagSpy).not.toHaveBeenCalled();
        expect(testInterceptor?.lastModifiedSpy).not.toHaveBeenCalled();
    });
});
