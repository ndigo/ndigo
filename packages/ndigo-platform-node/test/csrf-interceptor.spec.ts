/**
 */
// @vitest-environment node
import { describe, test, expect } from 'vitest';
import { Route } from '@ndigo/router';
import { CSRFRouteHandlerInterceptor, csrfToken } from '../src/csrf-interceptor';
import { NODE_REQUEST_ATTRIBUTE, NODE_RESPONSE_ATTRIBUTE, NodeRequest } from '../src/node-request';

function makeRoute(
    method: string | undefined,
    request: Partial<NodeRequest>,
    headers: Record<string, string> = {},
    path = '/test'
): Route {
    const nodeRequest: NodeRequest = {
        headers,
        body: request.body ?? {},
        cookies: request.cookies ?? {},
        session: request.session ?? {},
    };
    const response = {
        headersSent: false,
        setHeader: () => undefined,
        writeHead: () => undefined,
        end: () => undefined,
        headers: {},
    };
    return {
        path,
        method,
        attributes: {
            [NODE_REQUEST_ATTRIBUTE]: nodeRequest,
            [NODE_RESPONSE_ATTRIBUTE]: response,
        },
    } as unknown as Route;
}

describe('CSRFRouteHandlerInterceptor', () => {
    test('paths scope minting and validation to the covered routes', () => {
        const interceptor = new CSRFRouteHandlerInterceptor({ paths: ['/incidents/new'] });

        // Uncovered path: a tokenless mutation passes untouched.
        expect(interceptor.preHandle(makeRoute('POST', {}, {}, '/api/incidents'))).toBe(true);

        // Covered path: the same tokenless mutation is rejected.
        expect(interceptor.preHandle(makeRoute('POST', {}, {}, '/incidents/new'))).toBe(false);
    });

    test('excludePaths wins over paths', () => {
        const interceptor = new CSRFRouteHandlerInterceptor({
            paths: ['/incidents'],
            excludePaths: ['/incidents/api'],
        });

        expect(interceptor.preHandle(makeRoute('POST', {}, {}, '/incidents/api/sync'))).toBe(true);
        expect(interceptor.preHandle(makeRoute('POST', {}, {}, '/incidents/new'))).toBe(false);
    });

    test('csrfToken exposes the minted token to the handler', () => {
        const headers: Record<string, string> = {};
        const response = {
            headersSent: false,
            setHeader: (name: string, value: string) => {
                headers[name] = value;
            },
            writeHead: () => undefined,
            end: () => undefined,
        };
        const route = makeRoute('GET', {});
        (route.attributes as Record<string, unknown>)[NODE_RESPONSE_ATTRIBUTE] = response;
        const interceptor = new CSRFRouteHandlerInterceptor();

        expect(interceptor.preHandle(route)).toBe(true);
        const token = csrfToken(route);
        expect(token).toBeDefined();
        // The rendered token IS the cookie value: no second mint, no duplicated attributes.
        expect(headers['Set-Cookie']).toBe(`__Host-ndigo-csrf=${token ?? ''}; SameSite=Lax; Secure; Path=/`);

        // A later request with the cookie reuses it.
        const next = makeRoute(
            'POST',
            { cookies: { '__Host-ndigo-csrf': token ?? '' } },
            { 'x-csrf-token': token ?? '' }
        );
        expect(interceptor.preHandle(next)).toBe(true);
        expect(csrfToken(next)).toBe(token);
    });

    test('issues a cookie on a safe GET with no existing token', () => {
        const headers: Record<string, string> = {};
        const interceptor = new CSRFRouteHandlerInterceptor();
        const response = {
            headersSent: false,
            setHeader: (name: string, value: string) => {
                headers[name] = value;
            },
            writeHead: () => undefined,
            end: () => undefined,
        };
        const route = makeRoute('GET', {}) as unknown as Route;
        (route.attributes as Record<string, unknown>)[NODE_RESPONSE_ATTRIBUTE] = response;

        expect(interceptor.preHandle(route)).toBe(true);
        const cookie = headers['Set-Cookie'];
        expect(cookie).toMatch(/^__Host-ndigo-csrf=[A-Za-z0-9_-]+; SameSite=Lax; Secure; Path=\/$/);
    });

    test('Secure flag is overridable while defaulting on', () => {
        const headers: Record<string, string> = {};
        // A `__Host-` cookie must be Secure, so opting out uses a custom name
        // (the documented trade-off: no sibling-subdomain cookie tossing
        // protection — the deployment trusts its subdomains).
        const interceptor = new CSRFRouteHandlerInterceptor({
            cookieName: 'ndigo-csrf',
            cookieOptions: 'SameSite=None; Path=/',
        });
        const response = {
            headersSent: false,
            setHeader: (name: string, value: string) => {
                headers[name] = value;
            },
            writeHead: () => undefined,
            end: () => undefined,
        };
        const route = makeRoute('GET', {}) as unknown as Route;
        (route.attributes as Record<string, unknown>)[NODE_RESPONSE_ATTRIBUTE] = response;

        expect(interceptor.preHandle(route)).toBe(true);
        expect(headers['Set-Cookie']).toMatch(/^ndigo-csrf=[A-Za-z0-9_-]+; SameSite=None; Path=\/$/);
    });

    test('tokenBytes outside 16–1024 is rejected at construction', () => {
        expect(() => new CSRFRouteHandlerInterceptor({ tokenBytes: 8 })).toThrow(RangeError);
        expect(() => new CSRFRouteHandlerInterceptor({ tokenBytes: 0 })).toThrow(RangeError);
        expect(() => new CSRFRouteHandlerInterceptor({ tokenBytes: 4096 })).toThrow(RangeError);
        expect(() => new CSRFRouteHandlerInterceptor({ tokenBytes: 1.5 })).toThrow(RangeError);
        expect(() => new CSRFRouteHandlerInterceptor({ tokenBytes: 32 })).not.toThrow();
    });

    test('allows a mutating request with a matching header token', () => {
        const token = 'abc123def456';
        const interceptor = new CSRFRouteHandlerInterceptor();
        const route = makeRoute('POST', { cookies: { '__Host-ndigo-csrf': token } }, { 'x-csrf-token': token });

        expect(interceptor.preHandle(route)).toBe(true);
    });

    test('allows a mutating request with a matching body-field token', () => {
        const token = 'token-body';
        const interceptor = new CSRFRouteHandlerInterceptor();
        const route = makeRoute('POST', {
            cookies: { '__Host-ndigo-csrf': token },
            body: { csrf_token: token },
        });

        expect(interceptor.preHandle(route)).toBe(true);
    });

    test('rejects a mutating request without a token (403 written)', () => {
        let status = 0;
        let body = '';
        const mode = { rejected: false };
        const interceptor = new CSRFRouteHandlerInterceptor();
        const response = {
            headersSent: false,
            setHeader: () => undefined,
            writeHead: (s: number) => {
                status = s;
            },
            end: (b: string) => {
                body = b;
            },
        };
        const route = makeRoute('DELETE', { cookies: { '__Host-ndigo-csrf': 'real-token' } }) as unknown as Route;
        (route.attributes as Record<string, unknown>)[NODE_RESPONSE_ATTRIBUTE] = response;

        mode.rejected = interceptor.preHandle(route) === false;
        expect(mode.rejected).toBe(true);
        expect(status).toBe(403);
        expect(JSON.parse(body)).toMatchObject({
            type: 'urn:ndigo:forbidden',
            status: 403,
            detail: 'Invalid CSRF token',
        });
    });

    test('rejects a mutating request with a mismatched token', () => {
        const interceptor = new CSRFRouteHandlerInterceptor();
        const route = makeRoute(
            'PATCH',
            { cookies: { '__Host-ndigo-csrf': 'cookie-token' } },
            { 'x-csrf-token': 'different-token' }
        );

        expect(interceptor.preHandle(route)).toBe(false);
    });

    test('safe methods pass through even with a bad header', () => {
        const interceptor = new CSRFRouteHandlerInterceptor();
        const route = makeRoute('GET', { cookies: {} }, { 'x-csrf-token': 'whatever' });

        expect(interceptor.preHandle(route)).toBe(true);
    });

    test('rejects a token of a different length (SEC-9 length guard, no throw)', () => {
        const interceptor = new CSRFRouteHandlerInterceptor();
        // cookie-token is 12 chars; an 8-char submission must be rejected by
        // the explicit length guard before any constant-time compare.
        const route = makeRoute(
            'POST',
            { cookies: { '__Host-ndigo-csrf': 'cookie-token' } },
            { 'x-csrf-token': '12345678' }
        );

        expect(interceptor.preHandle(route)).toBe(false);
    });

    test('a same-character-count multibyte token is rejected with 403, not 500 (SEC-02)', () => {
        const interceptor = new CSRFRouteHandlerInterceptor();
        // 43 ASCII characters is the base64url encoding of 32 bytes. `é` is
        // two UTF-8 bytes, so 43 `é` characters match the JS-string length
        // guard but not the byte length — the comparison must reject, never
        // throw `RangeError` out of `timingSafeEqual`.
        const asciiToken = 'A'.repeat(43);
        const route = makeRoute(
            'POST',
            { cookies: { '__Host-ndigo-csrf': asciiToken } },
            { 'x-csrf-token': 'é'.repeat(43) }
        );

        expect(interceptor.preHandle(route)).toBe(false);
    });

    test('an ASCII token of equal byte length still verifies (SEC-02 no false rejects)', () => {
        const token = 'A'.repeat(43);
        const interceptor = new CSRFRouteHandlerInterceptor();
        const route = makeRoute('POST', { cookies: { '__Host-ndigo-csrf': token } }, { 'x-csrf-token': token });

        expect(interceptor.preHandle(route)).toBe(true);
    });

    test('a spoofed non-__Host cookie is ignored (cookie tossing rejected, SE-8)', () => {
        const spoofed = 'spoofed-token';
        const interceptor = new CSRFRouteHandlerInterceptor();
        // A sibling subdomain can set a `ndigo-csrf` cookie for the parent
        // domain and echo the same value in the body/header. The interceptor
        // reads only `__Host-ndigo-csrf`, so the tossed cookie is invisible and
        // the submission cannot match the freshly minted token.
        const route = makeRoute(
            'POST',
            { cookies: { 'ndigo-csrf': spoofed }, body: { csrf_token: spoofed } },
            { 'x-csrf-token': spoofed }
        );

        expect(interceptor.preHandle(route)).toBe(false);
    });
});
