/**
 */
import { describe, test, expect } from 'vitest';
import { GenericApplicationContext, StandardEnvironment, type ApplicationContext } from '@ndigo/context';
import { FrameworkError } from '@ndigo/core';
import { z } from 'zod';
import {
    RadixMetadataHandlerMapping,
    parameters,
    pathVariable,
    requestMapping,
    routeMapping,
    socketMapping,
    toolMapping,
    validatedBody,
} from '@ndigo/dispatcher';
import { RouteRegistry } from '@ndigo/router';
import { configurationProperties } from '@ndigo/boot';
import { property } from '@ndigo/context';
import { apiDocs } from '@ndigo/openapi';
import { inspectApplication, type MappingSource } from '../src/index';

const FIXED_NOW = '2020-01-01T00:00:00.000Z';

@routeMapping('/api')
class DemoController {
    @requestMapping({ value: '/items/{id}', method: 'GET', private: false })
    @parameters({ id: pathVariable('id') })
    item(id: string) {
        return id;
    }

    @requestMapping({ value: '/items', method: 'POST', private: false })
    create() {
        return 'ok';
    }

    @socketMapping('/chat')
    chat() {
        return 'ok';
    }
}

@routeMapping('/tools')
class ToolController {
    @requestMapping({ value: '/orders/{id}', method: 'GET', private: false })
    @toolMapping({ ui: { resourceUri: 'ui://tools/orders', visibility: ['app'] } })
    lookupOrder(): string {
        return 'a-1';
    }
}

const TransitionSchema = z.object({ action: z.string() });

@routeMapping('/forms')
class BodyController {
    @requestMapping({ value: '/incidents/{id}/transition', method: 'POST', private: false })
    @parameters({ id: pathVariable('id'), input: validatedBody(TransitionSchema) })
    transition(id: string, input: z.infer<typeof TransitionSchema>) {
        return input;
    }
}

@configurationProperties('server')
class ServerConfig {
    @property('port', Number as unknown as new () => number) port!: number;
    @property('host') host!: string;
}

/**
 * A minimal `ApplicationContext` stub: the manifest reads only `name`,
 * `environment.activeProfiles`, and the environment's presence/origin probes.
 * Deliberately omits `getProperty`: the manifest must never read a value.
 */
function contextWith(properties: Record<string, string> = {}, profiles: string[] = ['dev']): ApplicationContext {
    return {
        name: 'test-app',
        environment: {
            activeProfiles: profiles,
            hasProperty: (key: string) => key in properties,
            originOf: (key: string) => (key in properties ? 'boot' : null),
        },
    } as unknown as ApplicationContext;
}

function buildMapping(): RadixMetadataHandlerMapping {
    const ctx = new GenericApplicationContext('inspect-mapping');
    ctx.setValue('demoController', new DemoController());
    const mapping = new RadixMetadataHandlerMapping();
    mapping.setApplicationContext(ctx);
    mapping.init();
    return mapping;
}

describe('inspectApplication', () => {
    test('emits a versioned manifest with a pinned timestamp and app identity', () => {
        const manifest = inspectApplication({ context: contextWith(), now: FIXED_NOW });

        expect(manifest.version).toBe(1);
        expect(manifest.generatedAt).toBe(FIXED_NOW);
        expect(manifest.app).toEqual({ name: 'test-app', profiles: ['dev'] });
        expect(manifest.routes).toEqual([]);
        expect(manifest.mappings).toEqual([]);
        expect(manifest.config).toEqual([]);
    });

    test('defaults generatedAt to the current ISO time when now is not injected', () => {
        const manifest = inspectApplication({ context: contextWith() });

        expect(Number.isNaN(Date.parse(manifest.generatedAt))).toBe(false);
    });

    test('reports configuration-derived paths at their effective path in routes and mappings', () => {
        let callbackPath = '/login/oidc/callback';
        @routeMapping('/')
        class DynamicOIDCCallbackController {
            @requestMapping({ value: () => callbackPath, name: 'oidcCallback', method: 'GET' })
            callback() {
                return { ok: true };
            }
        }

        const registry = new RouteRegistry();
        registry.scanSources([DynamicOIDCCallbackController], new GenericApplicationContext('routes-dynamic'));
        const ctx = new GenericApplicationContext('inspect-dynamic');
        ctx.setValue('dynamicOIDCCallbackController', new DynamicOIDCCallbackController());
        const mapping = new RadixMetadataHandlerMapping();
        mapping.setApplicationContext(ctx);
        mapping.init();

        const manifest = inspectApplication({
            context: contextWith(),
            routes: registry,
            mappings: [mapping],
            now: FIXED_NOW,
        });

        expect(manifest.routes).toContainEqual({ name: 'oidcCallback', path: '/login/oidc/callback' });
        expect(manifest.mappings).toContainEqual({
            pattern: '/login/oidc/callback',
            name: 'oidcCallback',
            httpMethods: ['GET'],
            handler: { class: 'DynamicOIDCCallbackController', method: 'callback' },
        });
        expect(manifest.routes.some((route) => route.path.includes('*'))).toBe(false);
        expect(manifest.mappings.some((row) => row.pattern.includes('*'))).toBe(false);
    });

    test('enumerates and sorts routes from a RouteRegistry', () => {
        const registry = new RouteRegistry();
        registry.scanSources([DemoController], new GenericApplicationContext('routes'));

        const manifest = inspectApplication({ context: contextWith(), routes: registry, now: FIXED_NOW });

        expect(manifest.routes).toEqual([
            { name: 'api.byId', path: '/api/items/{id}' },
            { name: 'api.chat', path: '/api/chat' },
            { name: 'api.items', path: '/api/items' },
        ]);
    });

    test('accepts explicit route descriptors and sorts them', () => {
        const manifest = inspectApplication({
            context: contextWith(),
            routes: [
                { name: 'b', path: '/b' },
                { name: 'a', path: '/a' },
            ],
            now: FIXED_NOW,
        });

        expect(manifest.routes).toEqual([
            { name: 'a', path: '/a' },
            { name: 'b', path: '/b' },
        ]);
    });

    test('route names are input-shape independent: a registry and its keyed entries agree', () => {
        const registry = new RouteRegistry();
        registry.scanSources([DemoController], new GenericApplicationContext('routes'));

        const fromRegistry = inspectApplication({ context: contextWith(), routes: registry, now: FIXED_NOW });
        const fromEntries = inspectApplication({
            context: contextWith(),
            routes: [...registry.entries()],
            now: FIXED_NOW,
        });

        expect(fromEntries.routes).toEqual(fromRegistry.routes);
        expect(fromRegistry.routes.map((route) => route.name)).toEqual(['api.byId', 'api.chat', 'api.items']);
    });

    test('carries route condition metadata for conditioned variants in the route rows', () => {
        @routeMapping('/incidents')
        class IncidentVariantsController {
            @routeMapping({ value: '/', name: 'list', method: 'GET', queryParams: '!view' })
            list() {
                return [];
            }

            @routeMapping({
                value: '/',
                name: 'compactList',
                method: 'GET',
                queryParams: 'view=compact',
                matrixParams: 'color=red',
            })
            compactList() {
                return [];
            }
        }
        const registry = new RouteRegistry();
        registry.scanSources([IncidentVariantsController], new GenericApplicationContext('routes-variants'));

        const manifest = inspectApplication({ context: contextWith(), routes: registry, now: FIXED_NOW });

        expect(manifest.routes).toEqual([
            {
                name: 'incidents.compactList',
                path: '/incidents',
                method: 'GET',
                queryParams: ['view=compact'],
                matrixParams: ['color=red'],
            },
            { name: 'incidents.list', path: '/incidents', method: 'GET', queryParams: ['!view'] },
        ]);
    });

    test('documents the deriveKey fallback for bare route definitions (no registry key)', () => {
        const registry = new RouteRegistry();
        registry.scanSources([DemoController], new GenericApplicationContext('routes'));
        const definitions = [...registry.entries()].map(([, definition]) => definition);

        const manifest = inspectApplication({ context: contextWith(), routes: definitions, now: FIXED_NOW });

        expect(manifest.routes).toEqual([
            { name: 'byId', path: '/api/items/{id}' },
            { name: 'chat', path: '/api/chat' },
            { name: 'items', path: '/api/items' },
        ]);
    });

    test('enumerates mappings through the dispatcher read model (pattern, methods, handler, parameters)', () => {
        const manifest = inspectApplication({
            context: contextWith(),
            mappings: buildMapping(),
            now: FIXED_NOW,
        });

        expect(manifest.mappings).toEqual([
            {
                pattern: '/api/chat',
                socket: true,
                handler: { class: 'DemoController', method: 'chat' },
            },
            {
                pattern: '/api/items',
                httpMethods: ['POST'],
                handler: { class: 'DemoController', method: 'create' },
            },
            {
                pattern: '/api/items/{id}',
                httpMethods: ['GET'],
                handler: { class: 'DemoController', method: 'item' },
                parameters: [{ name: 'id', source: 'path:variable' }],
            },
        ]);
    });

    test('exposes mapping names and query/matrix condition expressions on mapping rows', () => {
        @routeMapping('/incidents')
        class ConditionedController {
            @routeMapping({
                value: '/',
                method: 'GET',
                queryParams: 'view=compact',
                matrixParams: 'color=red',
                name: 'compactList',
                private: false,
            })
            compact() {
                return [];
            }

            @routeMapping({ value: '/', method: 'GET', queryParams: '!view', private: false })
            list() {
                return [];
            }
        }
        const ctx = new GenericApplicationContext('inspect-conditions');
        ctx.setValue('conditionedController', new ConditionedController());
        const mapping = new RadixMetadataHandlerMapping();
        mapping.setApplicationContext(ctx);
        mapping.init();

        const manifest = inspectApplication({ context: contextWith(), mappings: mapping, now: FIXED_NOW });

        expect(manifest.mappings).toEqual([
            {
                pattern: '/incidents',
                name: 'compactList',
                httpMethods: ['GET'],
                queryParams: ['view=compact'],
                matrixParams: ['color=red'],
                handler: { class: 'ConditionedController', method: 'compact' },
            },
            {
                pattern: '/incidents',
                httpMethods: ['GET'],
                queryParams: ['!view'],
                handler: { class: 'ConditionedController', method: 'list' },
            },
        ]);
    });

    test('accepts a dispatcher-like source carrying handlerMappings', () => {
        const mapping = buildMapping();

        const manifest = inspectApplication({
            context: contextWith(),
            mappings: { handlerMappings: [mapping] },
            now: FIXED_NOW,
        });

        expect(manifest.mappings).toHaveLength(3);
    });

    test('carries the projected MCP tool name for @toolMapping handlers', () => {
        const ctx = new GenericApplicationContext('inspect-tools');
        ctx.setValue('toolController', new ToolController());
        const mapping = new RadixMetadataHandlerMapping();
        mapping.setApplicationContext(ctx);
        mapping.init();

        const manifest = inspectApplication({ context: contextWith(), mappings: mapping, now: FIXED_NOW });

        expect(manifest.mappings).toEqual([
            {
                pattern: '/tools/orders/{id}',
                httpMethods: ['GET'],
                tool: 'lookup_order',
                toolUi: 'ui://tools/orders',
                handler: { class: 'ToolController', method: 'lookupOrder' },
            },
        ]);
    });

    test('names a validated body parameter like the 422 detail does', () => {
        const ctx = new GenericApplicationContext('inspect-body');
        ctx.setValue('bodyController', new BodyController());
        const mapping = new RadixMetadataHandlerMapping();
        mapping.setApplicationContext(ctx);
        mapping.init();

        const manifest = inspectApplication({ context: contextWith(), mappings: mapping, now: FIXED_NOW });

        // A whole-source extractor carries no source name; the row falls
        // back to the @parameters key, matching the runtime 422 detail.
        expect(manifest.mappings).toEqual([
            {
                pattern: '/forms/incidents/{id}/transition',
                httpMethods: ['POST'],
                handler: { class: 'BodyController', method: 'transition' },
                parameters: [
                    { name: 'id', source: 'path:variable' },
                    { name: 'input', source: 'body:value' },
                ],
            },
        ]);
    });

    test('carries @apiDocs cachePolicy on route and mapping rows', () => {
        const cachePolicy = {
            etag: true,
            cacheControl: 'private, max-age=0, must-revalidate',
            vary: ['Cookie'],
        };
        @routeMapping('/cached')
        class CachedController {
            @requestMapping({ value: '/items', method: 'GET', private: false })
            @apiDocs({ cachePolicy })
            items() {
                return [];
            }
        }
        const registry = new RouteRegistry();
        registry.scanSources([CachedController], new GenericApplicationContext('routes-cached'));
        const ctx = new GenericApplicationContext('inspect-cached');
        ctx.setValue('cachedController', new CachedController());
        const mapping = new RadixMetadataHandlerMapping();
        mapping.setApplicationContext(ctx);
        mapping.init();

        const manifest = inspectApplication({
            context: contextWith(),
            routes: registry,
            mappings: mapping,
            now: FIXED_NOW,
        });

        expect(manifest.routes).toEqual([{ name: 'cached.items', path: '/cached/items', cachePolicy }]);
        expect(manifest.mappings).toEqual([
            {
                pattern: '/cached/items',
                httpMethods: ['GET'],
                handler: { class: 'CachedController', method: 'items' },
                cachePolicy,
            },
        ]);
    });

    test('emits sorted declared config keys with presence and origin but never values', () => {
        const secret = 'super-secret-value';
        const manifest = inspectApplication({
            context: contextWith({ 'server.port': secret }),
            configurationClasses: [ServerConfig],
            now: FIXED_NOW,
        });

        expect(manifest.config).toEqual([
            { key: 'server.host', hasValue: false },
            { key: 'server.port', type: 'number', origin: 'boot', hasValue: true },
        ]);
        for (const entry of manifest.config) {
            expect(Object.keys(entry)).not.toContain('value');
        }
        expect(JSON.stringify(manifest)).not.toContain(secret);
    });

    test('probes presence only: a cipher value with a counting/throwing decryptor is never decrypted', () => {
        const environment = new StandardEnvironment([{ 'server.port': '{cipher:v1:AAAA}' }]);
        let decryptCalls = 0;
        environment.applySecretDecryptor({
            decrypt() {
                decryptCalls += 1;
                throw new Error('decryptor must never be consulted by @ndigo/inspect');
            },
        });
        const context = { name: 'secret-app', environment } as unknown as ApplicationContext;

        const manifest = inspectApplication({ context, configurationClasses: [ServerConfig], now: FIXED_NOW });

        expect(decryptCalls).toBe(0);
        expect(manifest.config).toContainEqual({ key: 'server.port', type: 'number', hasValue: true });
    });

    test('sorts and de-duplicates active profiles', () => {
        const manifest = inspectApplication({
            context: contextWith({}, ['prod', 'dev', 'dev', 'test']),
            now: FIXED_NOW,
        });

        expect(manifest.app.profiles).toEqual(['dev', 'prod', 'test']);
    });

    test('reports management endpoint exposure when the context publishes a source', () => {
        const context = {
            name: 'management-app',
            environment: { activeProfiles: ['dev'] },
            getValue: (key: string) =>
                key === 'managementExposure'
                    ? {
                          get endpoints() {
                              return [
                                  { id: 'metrics', path: '/metrics', exposed: true },
                                  { id: 'health', path: '/health', exposed: true },
                                  { id: 'env', path: '/env', exposed: false },
                                  { id: 'malformed' },
                              ];
                          },
                      }
                    : undefined,
        } as unknown as ApplicationContext;

        const manifest = inspectApplication({ context, now: FIXED_NOW });

        expect(manifest.management).toEqual({
            endpoints: [
                { id: 'env', path: '/env', exposed: false },
                { id: 'health', path: '/health', exposed: true },
                { id: 'metrics', path: '/metrics', exposed: true },
            ],
        });
    });

    test('omits management when the context publishes no exposure source', () => {
        const manifest = inspectApplication({ context: contextWith(), now: FIXED_NOW });

        expect(manifest.management).toBeUndefined();
        expect('management' in manifest).toBe(false);
    });

    test('rejects a null mapping source with a typed FrameworkError naming the accepted shapes', () => {
        expect(() =>
            inspectApplication({
                context: contextWith(),
                mappings: null as unknown as MappingSource,
                now: FIXED_NOW,
            })
        ).toThrow(FrameworkError);
    });
});

describe('context-derived manifest', () => {
    test('a context-only manifest equals the explicit-source manifest', () => {
        const routes = new RouteRegistry();
        routes.scanSources([DemoController], new GenericApplicationContext('routes'));
        const mapping = buildMapping();
        const context = new GenericApplicationContext('derived');
        context.setValue('routeRegistry', routes);
        // The mapping table is a structural stand-in for the dispatcher the
        // platform publishes; the token's type demands a dispatcher.
        // oxlint-disable-next-line @ndigo/no-string-token-lookup -- structural stand-in, not the real dispatcher type
        context.setValue('dispatcher', mapping);

        const derived = inspectApplication({ context, now: FIXED_NOW });
        const explicit = inspectApplication({
            context: contextWith(),
            routes,
            mappings: mapping,
            now: FIXED_NOW,
        });

        expect(derived.version).toBe(1);
        expect(derived.routes).toEqual(explicit.routes);
        expect(derived.mappings).toEqual(explicit.mappings);
        expect(derived.jobs).toEqual([]);
        expect(derived.config).toEqual(explicit.config);
    });

    test('a context without the entries yields no routes and no mappings', () => {
        const context = new GenericApplicationContext('empty');

        const manifest = inspectApplication({ context, now: FIXED_NOW });

        expect(manifest.routes).toEqual([]);
        expect(manifest.mappings).toEqual([]);
    });

    test('explicit inputs win over the context', () => {
        const context = new GenericApplicationContext('override');
        context.setValue('routeRegistry', new RouteRegistry());
        // oxlint-disable-next-line @ndigo/no-string-token-lookup -- structural stand-in, not the real dispatcher type
        context.setValue('dispatcher', buildMapping());

        const manifest = inspectApplication({
            context,
            routes: [{ name: 'explicit', path: '/explicit' }],
            mappings: [],
            now: FIXED_NOW,
        });

        expect(manifest.routes).toEqual([{ name: 'explicit', path: '/explicit' }]);
        expect(manifest.mappings).toEqual([]);
    });

    test('route entries the app scans manually are contained in the context set', () => {
        // The generated app shape: the controller is an @entry() instance, so
        // the explicit inspect entry scanned it by hand while boot's registry
        // (after the entry fix) already carries it.
        const routes = new RouteRegistry();
        routes.scanSources([DemoController], new GenericApplicationContext('routes'));
        const context = new GenericApplicationContext('entry');
        context.setValue('routeRegistry', routes);

        const explicit = inspectApplication({
            context: contextWith(),
            routes,
            now: FIXED_NOW,
        });
        const derived = inspectApplication({ context, now: FIXED_NOW });

        for (const route of explicit.routes) {
            expect(derived.routes).toContainEqual(route);
        }
    });

    test('jobs are sorted by type and never carry the handler function', () => {
        const registry = {
            handlers: [
                {
                    type: 'email.send',
                    name: 'outbox.flush',
                    run: () => 'secret-handler',
                    timeoutMs: 5000,
                },
                {
                    type: 'audit.append',
                    name: 'ledger.record',
                    maxAttempts: 3,
                    run: () => 'secret-handler',
                },
            ],
        };

        const manifest = inspectApplication({ context: contextWith(), jobs: registry, now: FIXED_NOW });

        expect(manifest.jobs).toEqual([
            { type: 'audit.append', name: 'ledger.record', maxAttempts: 3 },
            { type: 'email.send', name: 'outbox.flush', timeoutMs: 5000 },
        ]);
        expect(JSON.stringify(manifest)).not.toContain('secret-handler');
    });

    test('a job registry without handlers yields an empty slice', () => {
        const manifest = inspectApplication({ context: contextWith(), jobs: { handlers: [] }, now: FIXED_NOW });

        expect(manifest.jobs).toEqual([]);
    });
});
