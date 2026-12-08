/**
 * `@whenFeature` metadata + `FeatureGateRouteHandlerInterceptor` contracts:
 * the metadata gate, the 404 problem-document denial, method-over-class
 * precedence, untouched un-gated routes, and the live-refresh flip through
 * the real `NodeAutoConfiguration` wiring.
 */
// @vitest-environment node
import { describe, test, afterAll, expect } from 'vitest';
import type { ServerResponse } from 'node:http';
import type { Route } from '@ndigo/router';
import { MetadataConfigApplicationContext, StandardEnvironment, configuration, entry } from '@ndigo/context';
import { getMapping, requestMapping } from '@ndigo/dispatcher';
import {
    FLAG_EVALUATOR,
    PropertyFlagProvider,
    whenFeature,
    type FlagEvaluation,
    type FlagEvaluationContext,
    type FlagEvaluator,
    type FlagValue,
} from '@ndigo/flags';
import { NodeAutoConfiguration } from '../src/node-auto-configuration';
import { NodeDispatcher } from '../src/node-dispatcher';
import { NodeHTTPServerAdapter } from '../src/node-http-server-adapter';
import { FeatureGateRouteHandlerInterceptor } from '../src/feature-gate-interceptor';
import { NODE_REQUEST_ATTRIBUTE, NODE_RESPONSE_ATTRIBUTE, type NodeRequest } from '../src/node-request';
import { FLAG_CONTEXT_RESOLVER } from '../src/context-tokens';
import {
    ClientAddressFlagContextResolver,
    SessionPrincipalFlagContextResolver,
    type FlagEvaluationContextResolver,
} from '../src/flag-context-resolver';
import { DefaultPrincipal } from '@ndigo/auth-core';

/** A route with a response sink (`writeProblem` target). */
function routeWithResponse(): { route: Route; res: ServerResponse; body: () => string } {
    let body = '';
    const flags = { writableEnded: false };
    const res = {
        get writableEnded() {
            return flags.writableEnded;
        },
        writeHead(_status: number, _headers: Record<string, string>) {
            // no-op sink
        },
        end(chunk: string) {
            body = chunk;
            flags.writableEnded = true;
        },
    } as unknown as ServerResponse;
    return {
        route: { attributes: { [NODE_RESPONSE_ATTRIBUTE]: res } } as unknown as Route,
        res,
        body: () => body,
    };
}

/** A controller instance carrying method-level `@whenFeature` metadata. */
function gatedHandler(flag: string): object {
    class TodoController {
        @whenFeature(flag)
        @requestMapping('/todo/due')
        due() {
            return 'due';
        }
    }
    return new TodoController();
}

describe('FeatureGateRouteHandlerInterceptor', () => {
    test('un-gated handlers pass through untouched', async () => {
        const interceptor = new FeatureGateRouteHandlerInterceptor({
            evaluator: new PropertyFlagProvider({ getProperty: () => undefined }),
        });
        const result = await interceptor.preHandle(routeWithResponse().route, { handler: {}, method: 'a' });
        expect(result).toBe(true);
    });

    test('gated handler with an on flag passes', async () => {
        const interceptor = new FeatureGateRouteHandlerInterceptor({
            evaluator: new PropertyFlagProvider({
                getProperty: (key: string) => (key === 'feature.pay' ? true : undefined),
            }),
        });
        const result = await interceptor.preHandle(routeWithResponse().route, {
            handler: gatedHandler('pay'),
            method: 'due',
        });
        expect(result).toBe(true);
    });

    test('gated handler with an off flag is denied 404 with a problem doc', async () => {
        const interceptor = new FeatureGateRouteHandlerInterceptor({
            evaluator: new PropertyFlagProvider({
                getProperty: (key: string) => (key === 'feature.pay' ? false : undefined),
            }),
        });
        const { route, res, body } = routeWithResponse();
        const denial = await interceptor.preHandle(route, { handler: gatedHandler('pay'), method: 'due' });
        expect(denial).toMatchObject({ statusCode: 404 });
        expect(res.writableEnded).toBe(true);
        expect(body()).toContain('urn:ndigo:not-found');
        expect(body()).toContain('Feature not enabled');
    });

    test('a missing flag evaluates DEFAULT → the gate is closed (404)', async () => {
        const interceptor = new FeatureGateRouteHandlerInterceptor({
            evaluator: new PropertyFlagProvider({ getProperty: () => undefined }),
        });
        const { route, res } = routeWithResponse();
        const denial = await interceptor.preHandle(route, { handler: gatedHandler('absent'), method: 'due' });
        expect(denial).toMatchObject({ statusCode: 404 });
        expect(res.writableEnded).toBe(true);
    });

    test('method-level gate wins over a class-level gate', async () => {
        const interceptor = new FeatureGateRouteHandlerInterceptor({
            evaluator: new PropertyFlagProvider({ getProperty: (key: string) => key === 'feature.on' }),
        });
        @whenFeature('off')
        class Controller {
            @whenFeature('on')
            @requestMapping('/x')
            method() {
                return 'ok';
            }
        }
        const result = await interceptor.preHandle(routeWithResponse().route, {
            handler: new Controller(),
            method: 'method',
        });
        expect(result).toBe(true);
    });
});

describe('FeatureGateRouteHandlerInterceptor targeting context + rollouts ( addendum)', () => {
    /** A route carrying a client address (the targeting key source). */
    function routeFrom(address: string): Route {
        return {
            attributes: {
                [NODE_REQUEST_ATTRIBUTE]: { remoteAddress: address } as NodeRequest,
                [NODE_RESPONSE_ATTRIBUTE]: routeWithResponse().res,
            },
        } as unknown as Route;
    }

    test('the client IP is passed as the evaluation targeting key', async () => {
        let received: string | undefined;
        const spy: FlagEvaluator = {
            kind: 'spy',
            async evaluate<T extends FlagValue>(
                _flag: string,
                defaultValue: T,
                ctx?: FlagEvaluationContext
            ): Promise<FlagEvaluation<T>> {
                received = ctx?.targetingKey;
                return { value: false as T, reason: 'DEFAULT' };
            },
        };
        const interceptor = new FeatureGateRouteHandlerInterceptor({ evaluator: spy });
        await interceptor.preHandle(routeFrom('198.51.100.2'), { handler: gatedHandler('pay'), method: 'due' });
        expect(received).toBe('ip:8c9bbd8a13b8a1f9016d2b64ef226bfdca4945918f299b5a34141013b8ae8ecc');
    });

    test('a 0% rollout gates everyone out; a 100% rollout admits the same requester', async () => {
        const closed = new FeatureGateRouteHandlerInterceptor({
            evaluator: new PropertyFlagProvider({
                getProperty: (key: string) =>
                    key === 'feature.pay' ? true : key === 'feature.rollout.pay' ? 0 : undefined,
            }),
        });
        expect(
            await closed.preHandle(routeFrom('198.51.100.2'), { handler: gatedHandler('pay'), method: 'due' })
        ).toMatchObject({ statusCode: 404 });

        const open = new FeatureGateRouteHandlerInterceptor({
            evaluator: new PropertyFlagProvider({
                getProperty: (key: string) =>
                    key === 'feature.pay' ? true : key === 'feature.rollout.pay' ? 1 : undefined,
            }),
        });
        expect(await open.preHandle(routeFrom('198.51.100.2'), { handler: gatedHandler('pay'), method: 'due' })).toBe(
            true
        );
    });
});

describe('@whenFeature through the real NodeAutoConfiguration wiring', () => {
    let adapter: NodeHTTPServerAdapter;
    let context: MetadataConfigApplicationContext;
    let base: string;

    afterAll(async () => {
        await adapter?.close();
        context?.close();
    });

    test('boots the FLAG_EVALUATOR entry and flips a gated route live on refresh', async () => {
        const environment = new StandardEnvironment([{ 'feature.noteFlags': false }]);
        context = new MetadataConfigApplicationContext('feature-gate');
        context.setEnvironment(environment);
        @requestMapping('/')
        class GatedController {
            @whenFeature('noteFlags')
            @requestMapping('/notes')
            flagged() {
                return { gated: true };
            }
        }
        context.register(NodeAutoConfiguration);
        context.setValue('gatedController', new GatedController());
        context.refresh();

        expect(context.getValue(FLAG_EVALUATOR)).toBeDefined();

        const dispatcher = context.getValue<NodeDispatcher>('dispatcher');
        adapter = new NodeHTTPServerAdapter(dispatcher);
        await adapter.listen(0, '127.0.0.1');
        base = `http://127.0.0.1:${(adapter.server as { address(): { port: number } }).address().port}`;

        // Flag off → gate closed: 404 problem doc.
        const off = await fetch(`${base}/notes`);
        expect(off.status).toBe(404);
        expect(await off.json()).toMatchObject({ type: 'urn:ndigo:not-found', status: 404 });

        // On refresh: a higher-precedence source flips the flag; the
        // read-through provider serves the new state without a restart.
        environment.getPropertySources().addFirst('runtime', { 'feature.noteFlags': true });
        environment.refresh();

        const on = await fetch(`${base}/notes`);
        expect(on.status).toBe(200);
        expect(await on.json()).toEqual({ gated: true });
    });

    test('a config-seeded flag is served by the default entry from the start', async () => {
        const seeded = new MetadataConfigApplicationContext('feature-seeded');
        seeded.setEnvironment(new StandardEnvironment([{ 'feature.greeting.flag': true }]));
        @requestMapping('/')
        class SeededController {
            @whenFeature('greeting.flag')
            @requestMapping('/greeting')
            greeting() {
                return 'hello';
            }
        }
        seeded.register(NodeAutoConfiguration);
        seeded.setValue('seededController', new SeededController());
        seeded.refresh();

        const dispatcher = seeded.getValue<NodeDispatcher>('dispatcher');
        const seededAdapter = new NodeHTTPServerAdapter(dispatcher);
        await seededAdapter.listen(0, '127.0.0.1');
        const seededBase = `http://127.0.0.1:${(seededAdapter.server as { address(): { port: number } }).address().port}`;
        try {
            const res = await fetch(`${seededBase}/greeting`);
            expect(res.status).toBe(200);
            // The handler returns a string → the JSON pipeline wraps it in quotes.
            expect(await res.text()).toBe('"hello"');
        } finally {
            await seededAdapter.close();
            seeded.close();
        }
    });

    test('an un-gated route in the same app is untouched', async () => {
        context = new MetadataConfigApplicationContext('feature-mixed');
        @requestMapping('/')
        class MixedController {
            @getMapping('/open')
            open() {
                return 'open';
            }
        }
        context.register(NodeAutoConfiguration);
        context.setValue('mixedController', new MixedController());
        context.refresh();

        const dispatcher = context.getValue<NodeDispatcher>('dispatcher');
        const mixedAdapter = new NodeHTTPServerAdapter(dispatcher);
        await mixedAdapter.listen(0, '127.0.0.1');
        const mixedBase = `http://127.0.0.1:${(mixedAdapter.server as { address(): { port: number } }).address().port}`;
        try {
            const res = await fetch(`${mixedBase}/open`);
            expect(res.status).toBe(200);
        } finally {
            await mixedAdapter.close();
            context.close();
        }
    });
});

describe('targeting-context resolvers', () => {
    /** A route carrying a node request (address and/or session bag). */
    function routeWith(request: Partial<NodeRequest>): Route {
        return {
            attributes: {
                [NODE_REQUEST_ATTRIBUTE]: { session: {}, ...request } as NodeRequest,
                [NODE_RESPONSE_ATTRIBUTE]: routeWithResponse().res,
            },
        } as unknown as Route;
    }

    test('the client-address resolver reads the resolved remote address', () => {
        const resolver = new ClientAddressFlagContextResolver();

        expect(resolver.resolve(routeWith({ remoteAddress: '203.0.113.9' }))).toEqual({
            targetingKey: 'ip:d861b7e91033ebc1c1e8e7af3929010158b3241b54ca87ef73e79c32f26400ec',
        });
        expect(resolver.resolve(routeWith({}))).toBeUndefined();
        expect(resolver.resolve(routeWith({ remoteAddress: '' }))).toBeUndefined();
    });

    test('the default resolver prefers the session principal (id + roles) over the address', () => {
        const resolver = new SessionPrincipalFlagContextResolver();

        const context = resolver.resolve(
            routeWith({
                remoteAddress: '203.0.113.9',
                session: { principal: new DefaultPrincipal('user-1', 'Ada', ['admin', 'beta']) },
            })
        );

        expect(context).toEqual({ targetingKey: 'user-1', attributes: { roles: ['admin', 'beta'] } });
    });

    test('the default resolver falls back to the client address without a principal', () => {
        const resolver = new SessionPrincipalFlagContextResolver();

        expect(resolver.resolve(routeWith({ remoteAddress: '203.0.113.9' }))).toEqual({
            targetingKey: 'ip:d861b7e91033ebc1c1e8e7af3929010158b3241b54ca87ef73e79c32f26400ec',
        });
        expect(resolver.resolve(routeWith({}))).toBeUndefined();
    });

    test('a malformed session principal is ignored (fail-safe to the address)', () => {
        const resolver = new SessionPrincipalFlagContextResolver();

        const context = resolver.resolve(
            routeWith({ remoteAddress: '203.0.113.9', session: { principal: { id: 'incomplete' } } })
        );

        expect(context).toEqual({
            targetingKey: 'ip:d861b7e91033ebc1c1e8e7af3929010158b3241b54ca87ef73e79c32f26400ec',
        });
    });

    test('the interceptor uses the built-in default when no entry or override is present', async () => {
        let received: FlagEvaluationContext | undefined;
        const spy: FlagEvaluator = {
            kind: 'spy',
            async evaluate<T extends FlagValue>(
                _flag: string,
                _defaultValue: T,
                ctx?: FlagEvaluationContext
            ): Promise<FlagEvaluation<T>> {
                received = ctx;
                return { value: true as T, reason: 'STATIC' };
            },
        };

        const interceptor = new FeatureGateRouteHandlerInterceptor({ evaluator: spy });
        await interceptor.preHandle(
            routeWith({
                remoteAddress: '203.0.113.9',
                session: { principal: new DefaultPrincipal('user-7', 'Grace', ['ops']) },
            }),
            { handler: gatedHandler('pay'), method: 'due' }
        );

        expect(received).toEqual({ targetingKey: 'user-7', attributes: { roles: ['ops'] } });
    });

    test('an explicit resolver override replaces the default', async () => {
        let received: FlagEvaluationContext | undefined;
        const spy: FlagEvaluator = {
            kind: 'spy',
            async evaluate<T extends FlagValue>(
                _flag: string,
                _defaultValue: T,
                ctx?: FlagEvaluationContext
            ): Promise<FlagEvaluation<T>> {
                received = ctx;
                return { value: true as T, reason: 'STATIC' };
            },
        };

        const interceptor = new FeatureGateRouteHandlerInterceptor({
            evaluator: spy,
            contextResolver: { resolve: () => ({ targetingKey: 'tenant-9', attributes: { plan: 'pro' } }) },
        });
        await interceptor.preHandle(routeWith({ remoteAddress: '203.0.113.9' }), {
            handler: gatedHandler('pay'),
            method: 'due',
        });

        expect(received).toEqual({ targetingKey: 'tenant-9', attributes: { plan: 'pro' } });
    });
});

describe('app entry overrides reach the gate', () => {
    test('FLAG_EVALUATOR and FLAG_CONTEXT_RESOLVER entries apply to @whenFeature routes', async () => {
        const seen: (FlagEvaluationContext | undefined)[] = [];
        const override: FlagEvaluator = {
            kind: 'override',
            async evaluate<T extends FlagValue>(
                _flag: string,
                _defaultValue: T,
                ctx?: FlagEvaluationContext
            ): Promise<FlagEvaluation<T>> {
                seen.push(ctx);
                return { value: true as T, reason: 'STATIC' };
            },
        };

        @configuration
        class OverrideConfiguration {
            @entry(FLAG_EVALUATOR)
            flagEvaluator(): FlagEvaluator {
                return override;
            }

            @entry(FLAG_CONTEXT_RESOLVER)
            flagContextResolver(): FlagEvaluationContextResolver {
                return { resolve: () => ({ targetingKey: 'tenant-42', attributes: { plan: 'enterprise' } }) };
            }
        }
        @requestMapping('/')
        class OverrideController {
            @whenFeature('override.flag')
            @requestMapping('/gated')
            gated() {
                return { gated: true };
            }
        }

        const context = new MetadataConfigApplicationContext('feature-override');
        // The flag is absent from the environment on purpose: only the app's
        // FLAG_EVALUATOR override can open the gate.
        context.setEnvironment(new StandardEnvironment([{ 'feature.unrelated': true }]));
        context.register(NodeAutoConfiguration);
        context.register(OverrideConfiguration);
        context.setValue('overrideController', new OverrideController());
        context.refresh();

        const dispatcher = context.getValue<NodeDispatcher>('dispatcher');
        const adapter = new NodeHTTPServerAdapter(dispatcher);
        await adapter.listen(0, '127.0.0.1');
        const base = `http://127.0.0.1:${(adapter.server as { address(): { port: number } }).address().port}`;
        try {
            const res = await fetch(`${base}/gated`);
            expect(res.status).toBe(200);
            expect(await res.json()).toEqual({ gated: true });
            // The override resolver fed the evaluation context through to the gate.
            expect(seen).toHaveLength(1);
            expect(seen[0]).toEqual({ targetingKey: 'tenant-42', attributes: { plan: 'enterprise' } });
        } finally {
            await adapter.close();
            context.close();
        }
    });
});
