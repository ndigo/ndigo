/**
 */
import { describe, test, expect } from 'vitest';
import type { AddressInfo } from 'node:net';
import { MetadataConfigApplicationContext } from '@ndigo/context';
import { getMapping, requestMapping } from '@ndigo/dispatcher';
import type { RadixMetadataHandlerMapping } from '@ndigo/dispatcher';
import { NodeDispatcher } from '../src/node-dispatcher';
import { NodeHTTPServerAdapter } from '../src/node-http-server-adapter';
import { NodeAutoConfiguration } from '../src/node-auto-configuration';
import { SecurityHeadersRouteHandlerInterceptor } from '../src/security-headers-interceptor';
import type { SecurityHeadersRouteHandlerInterceptorInit } from '../src/security-headers-interceptor';

/**
 * Security headers over a real socket: the default-on set, fallback
 * coverage of unmatched routes, per-header escape hatches, and the
 * WebSocket-aware CSP default.
 */

@requestMapping('/api')
class APIController {
    @getMapping('/quote')
    quote() {
        return { price: 42 };
    }

    @getMapping('/plain')
    plain() {
        return { ok: true };
    }
}

async function boot(options?: SecurityHeadersRouteHandlerInterceptorInit): Promise<{
    base: string;
    dispatcher: NodeDispatcher;
    adapter: NodeHTTPServerAdapter;
    close: () => Promise<void>;
}> {
    const context = new MetadataConfigApplicationContext('security-headers');
    context.register(NodeAutoConfiguration);
    context.setValue(APIController.name, new APIController());
    context.refresh(); // auto-initializes the handler mapping + dispatcher
    const handlerMapping = context.getValue<RadixMetadataHandlerMapping>('handlerMapping');
    const dispatcher = context.getValue<NodeDispatcher>('dispatcher');

    // Escape-hatch seam: replace the auto-config default instance with a
    // customized one (the documented entry-replacement posture; the array
    // entry is the default-on instance).
    if (options) {
        handlerMapping.interceptors.splice(0, 1, new SecurityHeadersRouteHandlerInterceptor(options));
    }

    const adapter = new NodeHTTPServerAdapter(dispatcher);
    await adapter.listen(0, '127.0.0.1');
    const base = `http://127.0.0.1:${(adapter.server as { address(): AddressInfo }).address().port}`;
    return {
        base,
        dispatcher,
        adapter,
        close: () => adapter.close(),
    };
}

describe('SecurityHeadersRouteHandlerInterceptor (default-on)', () => {
    test('sets the full framework default set on a normal dispatch', async () => {
        const { base, close } = await boot();
        try {
            const res = await fetch(`${base}/api/quote`);
            expect(res.status).toBe(200);
            const headers = res.headers;
            expect(headers.get('content-security-policy')).toContain("default-src 'self'");
            // The default connect-src is 'self' only — bare ws:/wss: are
            // gone unless the app explicitly opts in.
            expect(headers.get('content-security-policy')).toContain("connect-src 'self'");
            expect(headers.get('content-security-policy')).not.toContain('ws:');
            expect(headers.get('strict-transport-security')).toBe('max-age=31536000; includeSubDomains');
            expect(headers.get('x-frame-options')).toBe('SAMEORIGIN');
            expect(headers.get('x-content-type-options')).toBe('nosniff');
            expect(headers.get('referrer-policy')).toBe('no-referrer');
            expect(headers.get('cross-origin-resource-policy')).toBe('same-origin');
            expect(headers.get('cross-origin-opener-policy')).toBe('same-origin');
            expect(headers.get('origin-agent-cluster')).toBe('?1');
            expect(headers.get('x-dns-prefetch-control')).toBe('off');
            expect(headers.get('x-download-options')).toBe('noopen');
            expect(headers.get('x-permitted-cross-domain-policies')).toBe('none');
            expect(headers.get('x-xss-protection')).toBe('0');
        } finally {
            await close();
        }
    });

    test('404s short-circuited by the adapter stay exempt (documented deviation)', async () => {
        // Unmatched non-OPTIONS requests finalize in the adapter BEFORE the
        // dispatcher/interceptor chain runs — security headers cannot reach
        // them without an adapter-level seam. Acceptable: these responses
        // are fixed JSON problem documents (no HTML, no user reflection).
        // Revisit if HTML error pages ship.
        const { base, close } = await boot();
        try {
            const res = await fetch(`${base}/no/such/route`);
            expect(res.status).toBe(404);
            expect(res.headers.get('content-security-policy')).toBeNull();
        } finally {
            await close();
        }
    });

    test('contentSecurityPolicy: false escapes the CSP but keeps the rest', async () => {
        const { base, close } = await boot({ headers: { contentSecurityPolicy: false } });
        try {
            const res = await fetch(`${base}/api/quote`);
            expect(res.headers.get('content-security-policy')).toBeNull();
            expect(res.headers.get('x-content-type-options')).toBe('nosniff');
            expect(res.headers.get('strict-transport-security')).toBe('max-age=31536000; includeSubDomains');
        } finally {
            await close();
        }
    });

    test('explicit directives replace the default connect-src (useDefaults opt-in)', async () => {
        const { base, close } = await boot({
            headers: {
                contentSecurityPolicy: { useDefaults: true, directives: { 'connect-src': ["'self'"] } },
            },
        });
        try {
            const res = await fetch(`${base}/api/quote`);
            const csp = res.headers.get('content-security-policy');
            expect(csp).toContain('connect-src');
            expect(csp).not.toContain('ws:');
        } finally {
            await close();
        }
    });

    test('non-co-located WebSocket host opts in via an explicit wss:// source (SEC-4)', async () => {
        const { base, close } = await boot({
            headers: {
                contentSecurityPolicy: {
                    useDefaults: true,
                    directives: { 'connect-src': ["'self'", 'wss://sockets.example.com'] },
                },
            },
        });
        try {
            const res = await fetch(`${base}/api/quote`);
            const csp = res.headers.get('content-security-policy');
            expect(csp).toContain('connect-src');
            expect(csp).toContain('wss://sockets.example.com');
            // The explicit source, not a bare scheme, is what servers.
            expect(csp).not.toContain('ws: wss:');
            expect(csp).not.toContain("connect-src 'self' ws:");
        } finally {
            await close();
        }
    });

    test('enabled: false sends no security headers at all', async () => {
        const { base, close } = await boot({ enabled: false });
        try {
            const res = await fetch(`${base}/api/quote`);
            expect(res.headers.get('content-security-policy')).toBeNull();
            expect(res.headers.get('x-content-type-options')).toBeNull();
            expect(res.headers.get('strict-transport-security')).toBeNull();
        } finally {
            await close();
        }
    });

    test('connectSrc merges sources into the default CSP connect-src without replacing defaults', async () => {
        const { base, close } = await boot({
            connectSrc: [
                "'self'",
                'https://keys.example.com',
                'https://tokens.example.com',
                'https://keys.example.com',
            ],
        });
        try {
            const res = await fetch(`${base}/api/quote`);
            const csp = res.headers.get('content-security-policy');
            expect(csp).toContain("connect-src 'self' https://keys.example.com https://tokens.example.com");
            expect(csp).toContain("default-src 'self'");
            expect(csp).not.toContain("'self' 'self'");
        } finally {
            await close();
        }
    });

    test('connectSrc accepts a promise and merges with explicit CSP directives', async () => {
        const { base, close } = await boot({
            headers: {
                contentSecurityPolicy: {
                    useDefaults: true,
                    directives: { 'connect-src': ["'self'", 'wss://ws.example.com'] },
                },
            },
            connectSrc: Promise.resolve(['https://tokens.example.com']),
        });
        try {
            const res = await fetch(`${base}/api/quote`);
            const csp = res.headers.get('content-security-policy');
            expect(csp).toContain("connect-src 'self' wss://ws.example.com https://tokens.example.com");
        } finally {
            await close();
        }
    });

    test('connectSrc can resolve sources per route', async () => {
        const { base, close } = await boot({
            connectSrc: async (route) => (route.path === '/api/quote' ? ['https://tokens.example.com'] : []),
        });
        try {
            const quote = await fetch(`${base}/api/quote`);
            expect(quote.headers.get('content-security-policy')).toContain(
                "connect-src 'self' https://tokens.example.com"
            );
            const plain = await fetch(`${base}/api/plain`);
            expect(plain.headers.get('content-security-policy')).toContain("connect-src 'self'");
            expect(plain.headers.get('content-security-policy')).not.toContain('https://tokens.example.com');
        } finally {
            await close();
        }
    });

    test('connectSrc seeds a connect-src directive when a custom CSP omits it', async () => {
        const { base, close } = await boot({
            headers: {
                contentSecurityPolicy: {
                    useDefaults: false,
                    directives: { 'default-src': ["'self'"] },
                },
            },
            connectSrc: ['https://tokens.example.com'],
        });
        try {
            const res = await fetch(`${base}/api/quote`);
            const csp = res.headers.get('content-security-policy');
            expect(csp).toContain("connect-src 'self' https://tokens.example.com");
            expect(csp).toContain("default-src 'self'");
        } finally {
            await close();
        }
    });

    test('connectSrc is ignored when CSP is disabled and validates source tokens', async () => {
        const { base, close } = await boot({
            headers: { contentSecurityPolicy: false },
            connectSrc: ['https://tokens.example.com'],
        });
        try {
            const res = await fetch(`${base}/api/quote`);
            expect(res.headers.get('content-security-policy')).toBeNull();
        } finally {
            await close();
        }
        expect(() => new SecurityHeadersRouteHandlerInterceptor({ connectSrc: ['bad source'] })).toThrow(TypeError);
        expect(() => new SecurityHeadersRouteHandlerInterceptor({ connectSrc: ['bad;source'] })).toThrow(TypeError);
    });

    test('OIDC discovery origins (including cross-origin token/JWKS) flow into the CSP header', async () => {
        const { createServer } = await import('node:http');
        const { resolveOidcConnectSources } = await import('@ndigo/auth-client');
        let issuer = '';
        const discovery = createServer((_req, res) => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
                JSON.stringify({
                    issuer,
                    authorization_endpoint: `${issuer}/authorize`,
                    token_endpoint: 'https://tokens.other-example.com/token',
                    jwks_uri: 'https://keys.other-example.com/jwks',
                })
            );
        });
        await new Promise<void>((resolve) => discovery.listen(0, '127.0.0.1', resolve));
        const port = (discovery.address() as { port: number }).port;
        issuer = `http://127.0.0.1:${port}`;
        try {
            const connectSrc = await resolveOidcConnectSources({
                issuer,
                clientId: 'my-client',
                redirectUri: 'https://app.example.com/auth/oidc/callback',
                discovery: true,
            });
            const { base, close } = await boot({ connectSrc });
            try {
                const res = await fetch(`${base}/api/quote`);
                const csp = res.headers.get('content-security-policy');
                expect(csp).toContain("connect-src 'self'");
                expect(csp).toContain('https://tokens.other-example.com');
                expect(csp).toContain('https://keys.other-example.com');
            } finally {
                await close();
            }
        } finally {
            await new Promise<void>((resolve) => discovery.close(() => resolve()));
        }
    });
});
