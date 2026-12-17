/**
 * Regression: the docs auto-configuration must not shadow the platform
 * handler mapping's interceptor chain (#1088).
 */
// @vitest-environment node
import { describe, test, expect, beforeAll } from 'vitest';
import { authenticated, authorized, authenticatedSpec, authorizedRoles } from '@ndigo/auth-core';
import { MetadataConfigApplicationContext, configuration, entry } from '@ndigo/context';
import { denialOf, postMapping, requestMapping, RouteHandlerInterceptor, RouteHandlerMethod } from '@ndigo/dispatcher';
import { NodeAutoConfiguration, NodeDispatcher, NodeHTTPServerAdapter } from '../src/index';
import { OpenAPIDocsAutoConfiguration } from '../src/openapi-docs-auto-configuration';

const createCalls: string[] = [];

@requestMapping('/incidents')
class IncidentsController {
    @postMapping('/')
    @authenticated
    @authorized('responder')
    create() {
        createCalls.push('created');
        return { title: 'Anonymous' };
    }
}

@configuration
class IncidentsConfiguration {
    @entry()
    incidents() {
        return new IncidentsController();
    }
}

/**
 * Metadata-driven auth guard matching `AuthRouteGuard`'s denial contract:
 * it denies with 401 when the handler requires authentication and no
 * credential is presented (the test sends none).
 */
const anonymousAuthGuard: RouteHandlerInterceptor = {
    async preHandle(_route, handler) {
        const methodHandler = handler as RouteHandlerMethod | undefined;
        const target = methodHandler?.handler;
        const methodName = typeof methodHandler?.method === 'string' ? methodHandler.method : null;
        const requiresAuth =
            authenticatedSpec.has(target) || (methodName !== null && authenticatedSpec.has(target, methodName));
        const roles = [
            ...(authorizedRoles.of(target) ?? []),
            ...(methodName !== null ? (authorizedRoles.of(target, methodName) ?? []) : []),
        ];
        return requiresAuth || roles.length > 0 ? denialOf(401) : true;
    },
    async postHandle() {},
    async completeHandle() {},
};

describe('OpenAPIDocsAutoConfiguration — platform interceptor chain (#1088)', () => {
    let base: string;

    beforeAll(async () => {
        const context = new MetadataConfigApplicationContext('openapi-docs-platform-chain');
        context.register(NodeAutoConfiguration);
        // Register the app configuration before the docs auto-configuration —
        // this ordering previously let the docs mapping detect the app handler.
        context.register(IncidentsConfiguration);
        context.register(OpenAPIDocsAutoConfiguration);
        context.refresh();

        const dispatcher = context.getValue<NodeDispatcher>('dispatcher');
        const platformMapping = context.getValue<{ interceptors: RouteHandlerInterceptor[] }>('handlerMapping');
        platformMapping.interceptors.push(anonymousAuthGuard);

        const adapter = new NodeHTTPServerAdapter(dispatcher);
        await adapter.listen(0, '127.0.0.1');
        base = `http://127.0.0.1:${(adapter.server as { address(): { port: number } }).address().port}`;
    });

    test('anonymous mutation on a non-docs route is denied by the platform auth guard', async () => {
        const res = await fetch(`${base}/incidents`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ title: 'Anonymous' }),
        });
        expect(res.status).toBe(401);
        expect(createCalls).toEqual([]);
    });

    test('the docs endpoints still serve', async () => {
        expect((await fetch(`${base}/v3/api-docs`)).status).toBe(200);
        expect((await fetch(`${base}/swagger-ui/`)).status).toBe(200);
    });
});
