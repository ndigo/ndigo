/**
 */
import { describe, test, expect, vi } from 'vitest';
import { DefaultAuthSession, AnonymousPrincipal } from '@ndigo/auth-core';
import { HTTP } from '@ndigo/http';
import { AuthHeaderHTTPInterceptor } from '../src/auth-header-interceptor';

function makeRequest(url: string, method = 'GET'): Request {
    return new Request(new URL(url, 'http://localhost'), { method });
}

describe('AuthHeaderHTTPInterceptor', () => {
    test('does not add header when session is not authenticated', async () => {
        const session = new DefaultAuthSession();
        const interceptor = new AuthHeaderHTTPInterceptor(session);
        const request = makeRequest('/api/data');

        const result = await interceptor.preRequest(request, new HTTP());

        expect(result).toBeUndefined();
    });

    test('injects Authorization header for authenticated session', async () => {
        const session = new DefaultAuthSession();
        session.setPrincipal(new AnonymousPrincipal(), 'test-token');

        const interceptor = new AuthHeaderHTTPInterceptor(session);
        const request = makeRequest('/api/data');

        const result = await interceptor.preRequest(request, new HTTP());

        expect(result).toBeInstanceOf(Request);
        expect((result as Request).headers.get('Authorization')).toBe('Bearer test-token');
    });

    test('preserves existing headers when adding Authorization', async () => {
        const session = new DefaultAuthSession();
        session.setPrincipal(new AnonymousPrincipal(), 'token-789');

        const interceptor = new AuthHeaderHTTPInterceptor(session);
        const request = new Request(new URL('http://localhost/api'), {
            method: 'GET',
            headers: { 'X-Custom': 'value' },
        });

        const result = await interceptor.preRequest(request, new HTTP());

        expect((result as Request).headers.get('Authorization')).toBe('Bearer token-789');
        expect((result as Request).headers.get('X-Custom')).toBe('value');
    });

    test('does not add header when session has no token (not authenticated)', async () => {
        const session = new DefaultAuthSession();
        // Session starts unauthenticated — no token set
        expect(session.isAuthenticated).toBe(false);

        const interceptor = new AuthHeaderHTTPInterceptor(session);
        const request = makeRequest('/api/data');

        const result = await interceptor.preRequest(request, new HTTP());

        expect(result).toBeUndefined();
    });

    describe('origin scoping (SEC-05)', () => {
        function authenticatedSession(): DefaultAuthSession {
            const session = new DefaultAuthSession();
            session.setPrincipal(new AnonymousPrincipal(), 'session-token');
            return session;
        }

        test('injects into a configured origin', async () => {
            const interceptor = new AuthHeaderHTTPInterceptor(authenticatedSession(), {
                origins: ['https://api.example.com'],
            });

            const result = await interceptor.preRequest(new Request('https://api.example.com/me'), new HTTP());

            expect((result as Request).headers.get('Authorization')).toBe('Bearer session-token');
        });

        test('does not inject into an origin outside the allowlist', async () => {
            const interceptor = new AuthHeaderHTTPInterceptor(authenticatedSession(), {
                origins: ['https://api.example.com'],
            });

            const result = await interceptor.preRequest(
                new Request('https://third-party.example.net/feed'),
                new HTTP()
            );

            expect(result).toBeUndefined();
        });

        test('an explicit null allowlist keeps injecting everywhere', async () => {
            const interceptor = new AuthHeaderHTTPInterceptor(authenticatedSession(), { origins: null });

            const result = await interceptor.preRequest(new Request('https://api.example.com/me'), new HTTP());

            expect((result as Request).headers.get('Authorization')).toBe('Bearer session-token');
        });

        test('a non-configured interceptor keeps injecting everywhere (existing contract)', async () => {
            const interceptor = new AuthHeaderHTTPInterceptor(authenticatedSession());

            const result = await interceptor.preRequest(
                new Request('https://third-party.example.net/feed'),
                new HTTP()
            );

            expect((result as Request).headers.get('Authorization')).toBe('Bearer session-token');
        });
    });
});
