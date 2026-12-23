/**
 * Regression: the management auto-configuration must not shadow the platform
 * handler mapping's interceptor chain (#1223).
 */
// @vitest-environment node
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { MetadataConfigApplicationContext, configuration, entry } from '@ndigo/context';
import { denialOf, postMapping, requestMapping, type RouteHandlerInterceptor } from '@ndigo/dispatcher';
import { NodeAutoConfiguration, NodeDispatcher, NodeHTTPServerAdapter } from '@ndigo/platform-node';
import { ManagementAutoConfiguration } from '../src/management-auto-configuration';

const createCalls: string[] = [];

@requestMapping('/incidents')
class IncidentsController {
    @postMapping('/')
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

describe('ManagementAutoConfiguration — platform interceptor chain (#1223)', () => {
    let base: string;
    let adapter: NodeHTTPServerAdapter;

    beforeAll(async () => {
        const context = new MetadataConfigApplicationContext('management-platform-chain');
        context.register(NodeAutoConfiguration);
        // Register the app configuration before the management auto-configuration
        // — this ordering previously let the management mapping claim the app route.
        context.register(IncidentsConfiguration);
        context.register(ManagementAutoConfiguration);
        context.refresh();

        const dispatcher = context.getValue<NodeDispatcher>('dispatcher');
        const platformMapping = context.getValue<{ interceptors: RouteHandlerInterceptor[] }>('handlerMapping');
        platformMapping.interceptors.push({
            async preHandle() {
                return denialOf(401);
            },
            async postHandle() {},
            async completeHandle() {},
        });

        adapter = new NodeHTTPServerAdapter(dispatcher);
        await adapter.listen(0, '127.0.0.1');
        base = `http://127.0.0.1:${(adapter.server as { address(): { port: number } }).address().port}`;
    });

    afterAll(async () => {
        await adapter.close();
    });

    test('a non-management route is resolved by the platform mapping, not the management one', async () => {
        const res = await fetch(`${base}/incidents`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{}',
        });

        expect(res.status).toBe(401);
        expect(createCalls).toEqual([]);
    });

    test('the management endpoints still serve through their own mapping', async () => {
        expect((await fetch(`${base}/health`)).status).toBe(200);
        expect((await fetch(`${base}/metrics`)).status).toBe(200);
    });
});
