/**
 * End-to-end: dispatch runs inside the request scope, so a woven
 * `MethodInterceptor` — code with no plumbing — reads the dispatching route
 * and its session principal through the shipped accessors.
 */
// @vitest-environment node
import { describe, test, beforeAll, afterAll, expect } from 'vitest';
import type { AddressInfo } from 'node:net';
import { MetadataConfigApplicationContext } from '@ndigo/context';
import {
    getMapping,
    requestMapping,
    HANDLER_MAPPING,
    type RadixMetadataHandlerMapping,
    type RouteHandlerInterceptor,
} from '@ndigo/dispatcher';
import { DefaultPrincipal, type Principal } from '@ndigo/auth-core';
import { interceptMethods, type MethodInterceptor } from '@ndigo/advice';
import type { Route } from '@ndigo/router';

import { NodeAutoConfiguration } from '../src/node-auto-configuration';
import { NodeDispatcher } from '../src/node-dispatcher';
import { NodeHTTPServerAdapter } from '../src/node-http-server-adapter';
import { HTTPServer } from '../src/http-server';
import { currentPrincipal, currentRoute } from '../src/request-scope';
import { getNodeRequest } from '../src/node-request';

/** The actor the stub session interceptor puts on the bag for probed routes. */
const principal = new DefaultPrincipal('user-42', 'Ada', ['admin']);

/** Fills the session bag the way a session/identity interceptor does — per route. */
class SessionBagStubInterceptor implements RouteHandlerInterceptor {
    preHandle(route: Route): boolean {
        const request = getNodeRequest(route);
        if (request !== undefined && route.path === '/audit-probe') {
            request.session['principal'] = principal;
        }
        return true;
    }

    async postHandle(): Promise<void> {}

    async completeHandle(): Promise<void> {}
}

/** What the advice captured at call time, one entry per advised call. */
const captured: Array<{ principal: Principal | null; path: string | undefined }> = [];

const auditor: MethodInterceptor = {
    invoke(_invocation, next) {
        captured.push({ principal: currentPrincipal(), path: currentRoute()?.path });
        return next();
    },
};

@requestMapping('/')
class AuditProbeController {
    @getMapping('/audit-probe')
    probe(): { ok: boolean } {
        return { ok: true };
    }

    @getMapping('/audit-anon')
    anonymous(): { ok: boolean } {
        return { ok: true };
    }
}

describe('dispatch runs inside the request scope', () => {
    let context: MetadataConfigApplicationContext;
    let server: HTTPServer;
    let base: string;

    beforeAll(async () => {
        context = new MetadataConfigApplicationContext('request-scope');
        context.register(NodeAutoConfiguration);
        // The controller is woven by hand — the point under test is the
        // ambient scope, not the container path.
        context.setValue(AuditProbeController.name, interceptMethods(new AuditProbeController(), [{ use: auditor }]));
        context.refresh();

        const mapping = context.getValue<RadixMetadataHandlerMapping>(HANDLER_MAPPING);
        mapping.interceptors.push(new SessionBagStubInterceptor());

        const dispatcher = context.getValue<NodeDispatcher>('dispatcher');
        const adapter = new NodeHTTPServerAdapter(dispatcher);
        await adapter.listen(0, '127.0.0.1');
        const port = (adapter.server as unknown as { address: () => AddressInfo }).address().port;
        base = `http://127.0.0.1:${port}`;
        server = new HTTPServer(dispatcher, { adapter });
    });

    afterAll(async () => {
        await server?.close();
    });

    test('an advised method reads the principal its interceptor filled', async () => {
        const res = await fetch(`${base}/audit-probe`);
        expect(res.status).toBe(200);

        const seen = captured.at(-1);
        expect(seen?.principal?.id).toBe('user-42');
        expect(seen?.path).toBe('/audit-probe');
    });

    test('an empty session bag reads as anonymous — nothing fabricated', async () => {
        const res = await fetch(`${base}/audit-anon`);
        expect(res.status).toBe(200);

        const seen = captured.at(-1);
        expect(seen?.principal).toBeNull();
        expect(seen?.path).toBe('/audit-anon');
    });
});
