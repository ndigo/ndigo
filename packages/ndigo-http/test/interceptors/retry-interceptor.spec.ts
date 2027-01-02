/**
 */
import { describe, test, expect, beforeAll, afterEach, afterAll, vi } from 'vitest';
import { http as mswHttp, HttpResponse } from 'msw';
import { server } from '../_worker';
import { HTTP } from '../../src/http';
import { RetryHTTPInterceptor } from '../../src/interceptors/retry-interceptor';
import { NotOKHTTPInterceptor } from '../../src/interceptors/not-ok-interceptor';
import { HeaderHTTPInterceptor } from '../../src/interceptors/header-interceptor';
import { ErrorNormalizationHTTPInterceptor } from '../../src/interceptors/error-normalization-interceptor';
import { isAbortError, isTransportError, ResponseError } from '../../src/response-error';

describe('RetryHTTPInterceptor', () => {
    beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));

    afterEach(() => {
        server.resetHandlers();
        vi.useRealTimers();
    });

    afterAll(() => server.close());

    test('should not retry when retryLimit is 0 (default)', async () => {
        const interceptor = new RetryHTTPInterceptor();
        const http = new HTTP([interceptor, new NotOKHTTPInterceptor()]);

        // base handler at /retry/always-fails already returns 503
        let response: unknown;
        try {
            response = await http.request('http://localhost/retry/always-fails');
        } catch (error) {
            response = error;
        }

        expect(response).toBeInstanceOf(ResponseError);
        expect((response as ResponseError).status).toBe(503);
    });

    test('should retry once when retryLimit = 1', async () => {
        const interceptor = new RetryHTTPInterceptor({ retryLimit: 1 });
        const http = new HTTP([interceptor, new NotOKHTTPInterceptor()]);

        let callCount = 0;
        server.use(
            mswHttp.get('http://localhost/retry/success-after-1', () => {
                callCount++;
                if (callCount === 1) {
                    return HttpResponse.text('failed', { status: 503 });
                } else {
                    return HttpResponse.text('success');
                }
            })
        );

        const response = await http.request('http://localhost/retry/success-after-1');
        expect(response.status).toBe(200);
        expect(await response.text()).toBe('success');
    });

    test('should stop after retryLimit exhausted', async () => {
        const interceptor = new RetryHTTPInterceptor({ retryLimit: 2 });
        const http = new HTTP([interceptor, new NotOKHTTPInterceptor()]);

        // base handler already returns 503 for every call — no override needed
        let response: unknown;
        try {
            response = await http.request('http://localhost/retry/always-fails');
        } catch (error) {
            response = error;
        }

        expect(response).toBeInstanceOf(ResponseError);
        expect((response as ResponseError).status).toBe(503);
    });

    test('should respect retryStatusCodes filter', async () => {
        const interceptor = new RetryHTTPInterceptor({ retryStatusCodes: [503] });
        const http = new HTTP([interceptor, new NotOKHTTPInterceptor()]);

        // 404 — not in retryStatusCodes, should not retry (base handler returns 404)
        let response: unknown;
        try {
            response = await http.request('http://localhost/retry/fail-404');
        } catch (error) {
            response = error;
        }

        expect(response).toBeInstanceOf(ResponseError);
        expect((response as ResponseError).status).toBe(404);

        // 503 — in retryStatusCodes; override handler always returns 503 so retry exhausts
        server.use(
            mswHttp.get('http://localhost/retry/fail-503', () => {
                return HttpResponse.text('failed', { status: 503 });
            })
        );

        try {
            response = await http.request('http://localhost/retry/fail-503');
        } catch (error) {
            response = error;
        }

        expect(response).toBeInstanceOf(ResponseError);
        expect((response as ResponseError).status).toBe(503);
    });

    // Timer-based tests call postError() directly to avoid the need for
    // real async timers driving the full HTTP client pipeline.

    test('should use retryBufferInterval', async () => {
        vi.useFakeTimers();

        const interceptor = new RetryHTTPInterceptor({ retryLimit: 1, retryBufferInterval: 1 });
        const mockHTTP = {
            request: vi.fn().mockResolvedValue(new Response('success')),
        } as unknown as HTTP;
        const mockRequest = new Request('http://localhost/retry/with-interval');
        const mockResponse = new Response('failed', { status: 503 });
        const responseError = new ResponseError(mockResponse);

        const retryPromise = interceptor.postError(responseError, mockRequest, mockHTTP);

        // Timer hasn't fired yet — request not called
        expect(mockHTTP.request).not.toHaveBeenCalled();

        // Advance 1 second — setTimeout(fn, 1000) fires
        await vi.advanceTimersByTimeAsync(1000);

        const result = await retryPromise;
        expect(result?.status).toBe(200);
        expect(mockHTTP.request).toHaveBeenCalledTimes(1);
    });

    test('should use retryHeader override', async () => {
        vi.useFakeTimers();

        const interceptor = new RetryHTTPInterceptor({ retryLimit: 1, retryHeader: 'Retry-After' });
        const mockHTTP = {
            request: vi.fn().mockResolvedValue(new Response('success')),
        } as unknown as HTTP;
        const mockRequest = new Request('http://localhost/retry/with-header');
        const mockResponse = new Response('failed', {
            status: 503,
            headers: { 'Retry-After': '2' },
        });
        const responseError = new ResponseError(mockResponse);

        const retryPromise = interceptor.postError(responseError, mockRequest, mockHTTP);

        // At 999 ms — Retry-After: 2 means 2000 ms delay; timer hasn't fired yet
        await vi.advanceTimersByTimeAsync(999);
        expect(mockHTTP.request).not.toHaveBeenCalled();

        // Advance past 2 seconds total
        await vi.advanceTimersByTimeAsync(1001);

        const result = await retryPromise;
        expect(result?.status).toBe(200);
        expect(mockHTTP.request).toHaveBeenCalledTimes(1);
    });

    test('should preserve the request body across retries (COR-7)', async () => {
        // POST is not idempotent, so replaying it is opt-in (HTT-REV-006).
        const interceptor = new RetryHTTPInterceptor({ retryLimit: 1, retryMethods: ['POST'] });
        const http = new HTTP([interceptor, new NotOKHTTPInterceptor()]);

        let callCount = 0;
        const bodies: string[] = [];
        server.use(
            mswHttp.post('http://localhost/retry/with-body', async ({ request }) => {
                callCount++;
                bodies.push(await request.text());
                if (callCount === 1) {
                    return HttpResponse.text('failed', { status: 503 });
                }
                return HttpResponse.text('success');
            })
        );

        const response = await http.post('http://localhost/retry/with-body', {
            headers: { 'content-type': 'text/plain' },
            body: 'the-payload',
        });

        expect(response.status).toBe(200);
        expect(await response.text()).toBe('success');
        expect(callCount).toBe(2);

        // Both attempts must deliver the original payload — the retried
        // request must not be sent with an empty body.
        expect(bodies).toEqual(['the-payload', 'the-payload']);
    });

    test('retries a bodied POST when a later interceptor replaces the Request (HTT-REV-001)', async () => {
        // [Retry, HeaderLike, NotOK]: HeaderHTTPInterceptor rebuilds the Request,
        // so a clone keyed on the Request the retry saw would miss and the
        // retried body would throw "body object should not be disturbed or
        // locked". Retry state is keyed on the per-request settings instead.
        const interceptor = new RetryHTTPInterceptor({ retryLimit: 1, retryMethods: ['POST'] });
        const http = new HTTP([
            interceptor,
            new HeaderHTTPInterceptor({ csrfToken: 'csrf-token' }),
            new NotOKHTTPInterceptor(),
        ]);

        let callCount = 0;
        const bodies: string[] = [];
        server.use(
            mswHttp.post('http://localhost/retry/replaced-body', async ({ request }) => {
                callCount++;
                bodies.push(await request.text());
                if (callCount === 1) {
                    return HttpResponse.text('failed', { status: 503 });
                }
                return HttpResponse.text('success');
            })
        );

        const response = await http.post('http://localhost/retry/replaced-body', {
            headers: { 'content-type': 'text/plain' },
            body: 'replaced-payload',
        });

        expect(response.status).toBe(200);
        expect(await response.text()).toBe('success');
        expect(callCount).toBe(2);
        expect(bodies).toEqual(['replaced-payload', 'replaced-payload']);
    });

    test('does not retry a non-idempotent method by default (HTT-REV-006)', async () => {
        const interceptor = new RetryHTTPInterceptor({ retryLimit: 2 });
        const http = new HTTP([interceptor, new NotOKHTTPInterceptor()]);

        let callCount = 0;
        server.use(
            mswHttp.post('http://localhost/retry/post-default', () => {
                callCount++;
                return HttpResponse.text('failed', { status: 503 });
            })
        );

        const response = await http.post('http://localhost/retry/post-default', { body: 'x' });
        expect(response).toBeInstanceOf(ResponseError);
        expect((response as ResponseError).status).toBe(503);
        expect(callCount).toBe(1);
    });

    test('does not retry a non-retryable status by default (HTT-REV-006)', async () => {
        const interceptor = new RetryHTTPInterceptor({ retryLimit: 2 });
        const http = new HTTP([interceptor, new NotOKHTTPInterceptor()]);

        let callCount = 0;
        server.use(
            mswHttp.get('http://localhost/retry/default-404', () => {
                callCount++;
                return HttpResponse.text('failed', { status: 404 });
            })
        );

        const response = await http.request('http://localhost/retry/default-404');
        expect(response).toBeInstanceOf(ResponseError);
        expect((response as ResponseError).status).toBe(404);
        expect(callCount).toBe(1);
    });

    test('carries the attempt counter out of band, never on the wire (HTT-REV-006)', async () => {
        const interceptor = new RetryHTTPInterceptor({ retryLimit: 1 });
        const http = new HTTP([interceptor, new NotOKHTTPInterceptor()]);

        const seenAttemptHeaders: Array<string | null> = [];
        let callCount = 0;
        server.use(
            mswHttp.get('http://localhost/retry/header-free', ({ request }) => {
                callCount++;
                seenAttemptHeaders.push(request.headers.get('x-retry-attempt'));
                if (callCount === 1) {
                    return HttpResponse.text('failed', { status: 503 });
                }
                return HttpResponse.text('success');
            })
        );

        const response = await http.request('http://localhost/retry/header-free');
        expect(response.status).toBe(200);
        expect(seenAttemptHeaders).toEqual([null, null]);
    });

    test('retries transport failures by default without listing 418', async () => {
        const interceptor = new RetryHTTPInterceptor({ retryLimit: 1, retryStatusCodes: [503] });
        let attempts = 0;
        const http = new HTTP([new ErrorNormalizationHTTPInterceptor(), interceptor], {}, async () => {
            attempts++;
            if (attempts === 1) {
                throw new TypeError('fetch failed');
            }
            return new Response('recovered');
        });

        const response = await http.request('http://localhost/retry/transport');
        expect(response.status).toBe(200);
        expect(await response.text()).toBe('recovered');
        expect(attempts).toBe(2);
    });

    test('does not retry a real 418 response by default', async () => {
        const interceptor = new RetryHTTPInterceptor({ retryLimit: 2 });
        let attempts = 0;
        const http = new HTTP([new ErrorNormalizationHTTPInterceptor(), interceptor], {}, async () => {
            attempts++;
            return new Response('teapot', { status: 418 });
        });

        const response = await http.request('http://localhost/retry/teapot');
        expect(response).toBeInstanceOf(ResponseError);
        expect((response as ResponseError).transport).toBe(false);
        expect((response as ResponseError).aborted).toBe(false);
        expect((response as ResponseError).status).toBe(418);
        expect(attempts).toBe(1);
    });

    test('retryTransport: false stops transport retries while status retries still work', async () => {
        const interceptor = new RetryHTTPInterceptor({ retryLimit: 1, retryTransport: false });
        let attempts = 0;
        const http = new HTTP([new ErrorNormalizationHTTPInterceptor(), interceptor], {}, async () => {
            attempts++;
            throw new TypeError('fetch failed');
        });

        const response = await http.request('http://localhost/retry/no-transport');
        expect(response).toBeInstanceOf(ResponseError);
        expect(isTransportError(response)).toBe(true);
        expect(attempts).toBe(1);
    });

    test('a caller abort in the fetch phase resolves as an abort outcome and is never retried', async () => {
        const controller = new AbortController();
        let attempts = 0;
        const http = new HTTP(
            [new ErrorNormalizationHTTPInterceptor(), new RetryHTTPInterceptor({ retryLimit: 2 })],
            {},
            async (input) => {
                attempts++;
                const request = input as Request;
                const { promise, resolve, reject } = Promise.withResolvers<Response>();
                const timer = setTimeout(() => resolve(new Response('late')), 100);
                request.signal.addEventListener(
                    'abort',
                    () => {
                        clearTimeout(timer);
                        reject(request.signal.reason);
                    },
                    { once: true }
                );
                setTimeout(() => controller.abort(new DOMException('caller cancelled', 'AbortError')), 10);
                return promise;
            }
        );

        const result = await http.request('http://localhost/retry/abort-fetch', {
            signal: controller.signal,
        });
        expect(result).toBeInstanceOf(ResponseError);
        expect(isAbortError(result)).toBe(true);
        expect(isTransportError(result)).toBe(false);
        expect((result as ResponseError).aborted).toBe(true);
        expect((result as ResponseError).status).not.toBe(408);
        expect((result as ResponseError).message).toContain('caller cancelled');
        expect(attempts).toBe(1);
    });

    test('an abort during the retry backoff resolves as an abort outcome (HTT-REV-007)', async () => {
        const interceptor = new RetryHTTPInterceptor({ retryLimit: 1, retryBufferInterval: 1 });
        const controller = new AbortController();
        let attempts = 0;
        const http = new HTTP([interceptor, new NotOKHTTPInterceptor()], {}, async () => {
            attempts++;
            // Abort while the 1s backoff window is open.
            setTimeout(() => controller.abort(new DOMException('caller cancelled', 'AbortError')), 20);
            return new Response('failed', { status: 503 });
        });

        const result = await http.request('http://localhost/retry/abort-backoff', { signal: controller.signal });
        expect(result).toBeInstanceOf(ResponseError);
        expect(isAbortError(result)).toBe(true);
        expect(isTransportError(result)).toBe(false);
        expect((result as ResponseError).aborted).toBe(true);
        expect((result as ResponseError).message).toContain('caller cancelled');
        expect(attempts).toBe(1);
    });

    test('an abort during the retried fetch resolves as an abort outcome', async () => {
        const interceptor = new RetryHTTPInterceptor({ retryLimit: 1, retryBufferInterval: 0 });
        const controller = new AbortController();
        let attempts = 0;
        const http = new HTTP([interceptor, new NotOKHTTPInterceptor()], {}, async (input) => {
            attempts++;
            if (attempts === 1) {
                return new Response('failed', { status: 503 });
            }
            const request = input as Request;
            const { promise, resolve, reject } = Promise.withResolvers<Response>();
            const timer = setTimeout(() => resolve(new Response('late')), 100);
            request.signal.addEventListener(
                'abort',
                () => {
                    clearTimeout(timer);
                    reject(request.signal.reason);
                },
                { once: true }
            );
            setTimeout(() => controller.abort(new DOMException('cancelled retry', 'AbortError')), 10);
            return promise;
        });

        const result = await http.request('http://localhost/retry/abort-retried-fetch', {
            signal: controller.signal,
        });
        expect(result).toBeInstanceOf(ResponseError);
        expect(isAbortError(result)).toBe(true);
        expect((result as ResponseError).message).toContain('cancelled retry');
        expect(attempts).toBe(2);
    });
});
