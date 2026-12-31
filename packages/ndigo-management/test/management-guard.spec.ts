/**
 * Management guard surface: exposure vocabulary exports, path-scoping helpers,
 * the shipped bearer-token guard, and per-endpoint guard exclusions.
 */
// @vitest-environment node
import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { MetadataConfigApplicationContext } from '@ndigo/context';
import {
    NodeAutoConfiguration,
    NodeDispatcher,
    NodeHTTPServerAdapter,
    NODE_REQUEST_ATTRIBUTE,
} from '@ndigo/platform-node';
import { PathRoute } from '@ndigo/router';
import { denialOf, type RouteHandlerInterceptor } from '@ndigo/dispatcher';
import {
    BearerTokenGuard,
    MANAGEMENT_ENDPOINT_IDS,
    ManagementAutoConfiguration,
    ManagementAutoConfigurationInit,
    attachManagementGuard,
    endpointPath,
    guardedEndpointIds,
    isEndpointExposed,
    managementSchema,
    resolveExposure,
    resolveManagementGuardPaths,
    scopeGuardToPaths,
} from '../src/index';

const TOKEN = 'super-secret-token';

describe('management exposure vocabulary exports', () => {
    test('exports the endpoint ids, paths, resolution, and schema from the package entry', () => {
        expect(MANAGEMENT_ENDPOINT_IDS).toEqual(['health', 'metrics', 'info', 'loggers', 'env', 'configprops']);
        expect(MANAGEMENT_ENDPOINT_IDS.map((id) => endpointPath(id))).toEqual([
            '/health',
            '/metrics',
            '/info',
            '/loggers',
            '/env',
            '/configprops',
        ]);
        expect([...resolveExposure(['*'], ['env'])]).toEqual(['health', 'metrics', 'info', 'loggers', 'configprops']);
        expect(isEndpointExposed(undefined, undefined, 'health')).toBe(true);
        expect(isEndpointExposed(undefined, undefined, 'env')).toBe(false);
        expect(managementSchema.parse({}).endpoints.exposure.include).toEqual(['health', 'metrics']);
    });
});

describe('resolveManagementGuardPaths / scopeGuardToPaths / attachManagementGuard', () => {
    test('defaults to every management endpoint and applies exclusions by id or path', () => {
        expect(resolveManagementGuardPaths()).toEqual(MANAGEMENT_ENDPOINT_IDS.map((id) => endpointPath(id)));
        expect(resolveManagementGuardPaths({ exclude: ['health'] })).toEqual([
            '/metrics',
            '/info',
            '/loggers',
            '/env',
            '/configprops',
        ]);
        expect(resolveManagementGuardPaths({ exclude: ['/health', '/metrics'] })).toEqual([
            '/info',
            '/loggers',
            '/env',
            '/configprops',
        ]);
        expect(
            resolveManagementGuardPaths({ paths: ['/health', '/loggers', '/loggers'], exclude: ['/health'] })
        ).toEqual(['/loggers']);
        expect(guardedEndpointIds(['health'])).toEqual(['metrics', 'info', 'loggers', 'env', 'configprops']);
    });

    test('unknown non-path endpoint ids fail loud', () => {
        expect(() => resolveManagementGuardPaths({ exclude: ['healht'] })).toThrow(/unknown management endpoint id/);
        expect(() => resolveManagementGuardPaths({ paths: ['bogus'] })).toThrow(/unknown management endpoint id/);
    });

    test('scopeGuardToPaths intercepts exact roots and subpaths only, forwarding every hook', async () => {
        const calls: string[] = [];
        const guard: RouteHandlerInterceptor = {
            preHandle(route) {
                calls.push(`pre:${route.path}`);
                return true;
            },
            postHandle(route) {
                calls.push(`post:${route.path}`);
            },
            completeHandle(route, _handler, error) {
                calls.push(`complete:${route.path}:${error.message}`);
            },
        };
        const scoped = scopeGuardToPaths(guard, ['/loggers']);
        const route = (path: string) => new PathRoute(path);

        expect(await scoped.preHandle(route('/health'), undefined)).toBe(true);
        expect(await scoped.preHandle(route('/loggers'), undefined)).toBe(true);
        expect(await scoped.preHandle(route('/loggers/jobs'), undefined)).toBe(true);
        expect(await scoped.preHandle(route('/loggers-extra'), undefined)).toBe(true);
        await scoped.postHandle(route('/health'), undefined, undefined as never);
        await scoped.postHandle(route('/loggers/jobs'), undefined, undefined as never);
        await scoped.completeHandle(route('/health'), undefined, new Error('x'));
        await scoped.completeHandle(route('/loggers/jobs'), undefined, new Error('boom'));
        expect(calls).toEqual(['pre:loggers', 'pre:loggers/jobs', 'post:loggers/jobs', 'complete:loggers/jobs:boom']);
    });

    test('attachManagementGuard appends a scoped guard to an existing mapping', async () => {
        const calls: string[] = [];
        const guard: RouteHandlerInterceptor = {
            preHandle: (route) => {
                calls.push(route.path);
                return true;
            },
            postHandle: () => undefined,
            completeHandle: () => undefined,
        };
        const mapping = { interceptors: [] as RouteHandlerInterceptor[] };
        expect(attachManagementGuard(mapping, guard, { exclude: ['health'] })).toBe(mapping);
        expect(mapping.interceptors).toHaveLength(1);
        const attached = mapping.interceptors[0];
        if (attached === undefined) throw new Error('expected an attached interceptor');
        await attached.preHandle(new PathRoute('/health'), undefined);
        await attached.preHandle(new PathRoute('/info'), undefined);
        expect(calls).toEqual(['info']);

        const allExcluded = { interceptors: [] as RouteHandlerInterceptor[] };
        attachManagementGuard(allExcluded, guard, { exclude: [...MANAGEMENT_ENDPOINT_IDS] });
        expect(allExcluded.interceptors).toHaveLength(0);
    });
});

describe('BearerTokenGuard', () => {
    function routeWithAuthorization(value: string | undefined): PathRoute {
        const route = new PathRoute('/loggers');
        route.attributes[NODE_REQUEST_ATTRIBUTE] = { headers: { authorization: value } };
        return route;
    }

    test('accepts a valid bearer token (including multiple rotation tokens) and denies everything else', async () => {
        const guard = new BearerTokenGuard({ token: [TOKEN, 'next-token'] });
        expect(await guard.preHandle(routeWithAuthorization(`Bearer ${TOKEN}`), undefined)).toBe(true);
        expect(await guard.preHandle(routeWithAuthorization('bearer next-token'), undefined)).toBe(true);

        for (const header of [undefined, '', 'Basic abc', 'Bearer', 'Bearer wrong', `Token ${TOKEN}`]) {
            // oxlint-disable-next-line no-await-in-loop -- each malformed header is an independent denial assertion
            const outcome = await guard.preHandle(routeWithAuthorization(header), undefined);
            expect(outcome).toEqual({ statusCode: 401, body: { error: 'Unauthorized' } });
        }
    });

    test('supports custom unauthorized body and extractor; extractor errors fail closed', async () => {
        const custom = new BearerTokenGuard({
            token: TOKEN,
            extractAuthorization: () => `Bearer ${TOKEN}`,
            unauthorizedBody: { error: 'management access denied' },
        });
        expect(await custom.preHandle(new PathRoute('/info'), undefined)).toBe(true);

        const failingExtractor = new BearerTokenGuard({
            token: TOKEN,
            extractAuthorization: () => {
                throw new Error('boom');
            },
        });
        expect(await failingExtractor.preHandle(new PathRoute('/info'), undefined)).toEqual({
            statusCode: 401,
            body: { error: 'Unauthorized' },
        });
    });

    test('rejects missing/empty tokens at construction (fail closed)', () => {
        expect(() => new BearerTokenGuard({ token: '' })).toThrow(/non-empty/);
        expect(() => new BearerTokenGuard({ token: [] })).toThrow(/non-empty/);
        expect(() => new BearerTokenGuard({ token: ['ok', ''] })).toThrow(/non-empty/);
        expect(() => new BearerTokenGuard(undefined as never)).toThrow(/options are required/);
    });
});

describe('ManagementAutoConfiguration accessGuardExclude', () => {
    let base: string;
    let context: MetadataConfigApplicationContext;
    let adapter: NodeHTTPServerAdapter;

    beforeAll(async () => {
        class GuardedManagementAutoConfiguration extends ManagementAutoConfiguration {
            constructor() {
                const options: ManagementAutoConfigurationInit = {
                    exposure: { include: ['*'] },
                    accessGuard: new BearerTokenGuard({ token: TOKEN }),
                    accessGuardExclude: ['health'],
                };
                super(options);
            }
        }
        context = new MetadataConfigApplicationContext('management-guarded-exclusions');
        context.register(NodeAutoConfiguration);
        context.register(GuardedManagementAutoConfiguration);
        context.refresh();
        const dispatcher = context.getValue<NodeDispatcher>('dispatcher');
        adapter = new NodeHTTPServerAdapter(dispatcher);
        await adapter.listen(0, '127.0.0.1');
        base = `http://127.0.0.1:${(adapter.server as { address(): { port: number } }).address().port}`;
    });

    afterAll(async () => {
        await adapter.close();
        context.close();
    });

    test('leaves /health open while guarding /info, /loggers, /env, /configprops', async () => {
        const health = await fetch(`${base}/health`);
        expect(health.status).toBe(200);

        for (const path of ['/info', '/loggers', '/env', '/configprops', '/metrics']) {
            // oxlint-disable-next-line no-await-in-loop -- independent endpoint probes
            const denied = await fetch(`${base}${path}`);
            expect(denied.status, path).toBe(401);
            // oxlint-disable-next-line no-await-in-loop -- independent endpoint probes
            const allowed = await fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${TOKEN}` } });
            expect(allowed.status, path).toBe(200);
        }
    });

    test('still lets an app endpoint through untouched', async () => {
        const res = await fetch(`${base}/not-a-management-route`);
        expect(res.status).not.toBe(401);
    });

    test('helpers are usable for an app-owned mapping', () => {
        const guard = new BearerTokenGuard({ token: TOKEN });
        expect(guard).toBeInstanceOf(BearerTokenGuard);
        expect(resolveManagementGuardPaths({ exclude: ['health'] })).not.toContain('/health');
        expect(typeof scopeGuardToPaths).toBe('function');
        expect(typeof attachManagementGuard).toBe('function');
        expect(denialOf(401).statusCode).toBe(401);
    });
});
