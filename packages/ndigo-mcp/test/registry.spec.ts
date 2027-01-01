/**
 * Registry policy and invocation: read-only gating, feature gates, argument
 * routing, and result normalization.
 */
import { REDACTED_VALUE } from '@ndigo/context';
import { authenticated, authorized } from '@ndigo/auth-core';
import {
    getMapping,
    MethodParameter,
    MethodParameterType,
    ModelAndView,
    parameters,
    PathValueMethodArgumentResolver,
    requestSignalValue,
    resolveParameters,
    RouteHandlerMethod,
    routeValue,
    toolMapping,
} from '@ndigo/dispatcher';
import { whenFeature } from '@ndigo/flags';
import { SpanStatusCode, trace } from '@opentelemetry/api';
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { NodeBodyValueMethodArgumentResolver, ResponseEntity } from '@ndigo/platform-node';
import type { Route } from '@ndigo/router';
import { describe, expect, it } from 'vitest';
import { MCPToolDeniedError } from '../src/errors';
import { MCPToolRegistry, type MCPToolCall } from '../src/registry';
import { handlerMethod, mapping, table } from './_fixtures';

const PARAMETERS = [
    new MethodParameter(MethodParameterType.PATH, 'id', true, null, undefined, null, undefined, 'id'),
    new MethodParameter(MethodParameterType.QUERY, 'verbose', false, null, undefined, null, undefined, 'verbose'),
];

describe('MCPToolRegistry', () => {
    it('omits mutating tools in read-only mode from list and call', async () => {
        class Controller {
            @toolMapping({ name: 'get_order', readOnly: true })
            getOrder(): unknown {
                return null;
            }

            @toolMapping({ name: 'delete_order' })
            deleteOrder(): unknown {
                return null;
            }
        }
        const registry = MCPToolRegistry.from(
            table([
                {
                    mapping: mapping('/orders/:id'),
                    handlerMethod: handlerMethod(new Controller(), 'getOrder', PARAMETERS),
                },
                {
                    mapping: mapping('/orders/:id', 'DELETE'),
                    handlerMethod: handlerMethod(new Controller(), 'deleteOrder', PARAMETERS),
                },
            ]),
            { readOnly: true }
        );

        expect((await registry.listTools()).map((tool) => tool.name)).toEqual(['get_order']);
        // A hidden tool is a policy outcome, reported distinctly from a typo.
        await expect(registry.call('delete_order', { id: '1' })).rejects.toThrow(MCPToolDeniedError);
        await expect(registry.call('delete_order', { id: '1' })).rejects.toThrow(/registry is read-only/u);
        await expect(registry.call('missing', { id: '1' })).rejects.toThrow(/unknown or unavailable/u);
    });

    it('a read-only registry needs no policy for auth-decorated tools it hides', () => {
        class Controller {
            @authenticated
            @toolMapping({ name: 'delete_order' })
            deleteOrder(): unknown {
                return null;
            }
        }
        const source = table([
            {
                mapping: mapping('/orders/:id', 'DELETE'),
                handlerMethod: handlerMethod(new Controller(), 'deleteOrder', []),
            },
        ]);

        expect(() => MCPToolRegistry.from(source)).toThrow(/route guards/);
        // Read-only mode never admits the mutating tool, so it is not policy-relevant.
        expect(() => MCPToolRegistry.from(source, { readOnly: true })).not.toThrow();
    });

    it('hides feature-gated tools unless the evaluator enables them', async () => {
        class Controller {
            @toolMapping({ name: 'export_orders', readOnly: true })
            @whenFeature('orders.export')
            exportOrders(): unknown {
                return null;
            }
        }
        const source = table([
            { mapping: mapping('/orders/export'), handlerMethod: handlerMethod(new Controller(), 'exportOrders', []) },
        ]);

        const closed = MCPToolRegistry.from(source);
        expect(await closed.listTools()).toEqual([]);
        await expect(closed.call('export_orders')).rejects.toThrow(/feature 'orders\.export' is disabled/u);

        const off = MCPToolRegistry.from(source, { isFeatureEnabled: () => false });
        expect(await off.listTools()).toEqual([]);

        const on = MCPToolRegistry.from(source, { isFeatureEnabled: () => true });
        expect((await on.listTools()).map((tool) => tool.name)).toEqual(['export_orders']);
    });

    it('forwards a cancellation signal to the tool route and refuses already-aborted calls', async () => {
        class Controller {
            @toolMapping({ name: 'get_order', readOnly: true })
            getOrder(): unknown {
                return null;
            }
        }
        let seen: AbortSignal | undefined;
        const registry = MCPToolRegistry.from(
            table([
                {
                    mapping: mapping('/orders/:id'),
                    handlerMethod: handlerMethod(new Controller(), 'getOrder', [], (route) => {
                        seen = route.attributes['requestSignal'] as AbortSignal | undefined;
                        return { ok: true };
                    }),
                },
            ])
        );
        const controller = new AbortController();

        expect(await registry.call('get_order', { id: '1' }, { signal: controller.signal })).toEqual({ ok: true });
        expect(seen).toBe(controller.signal);

        const aborted = new AbortController();
        const reason = new Error('stop tool');
        aborted.abort(reason);
        await expect(registry.call('get_order', { id: '1' }, { signal: aborted.signal })).rejects.toBe(reason);
    });

    it('routes arguments through a synthetic Route', async () => {
        class Controller {
            @toolMapping({ name: 'get_order', readOnly: true })
            getOrder(): unknown {
                return null;
            }
        }
        let captured: Route | undefined;
        const registry = MCPToolRegistry.from(
            table([
                {
                    mapping: mapping('/orders/:id'),
                    handlerMethod: handlerMethod(new Controller(), 'getOrder', PARAMETERS, (route) => {
                        captured = route;
                        return { ok: true };
                    }),
                },
            ])
        );

        expect(await registry.call('get_order', { id: '42', verbose: true })).toEqual({ ok: true });
        expect(captured?.path).toBe('/orders/42');
        expect(captured?.params).toEqual({ id: '42' });
        expect(captured?.method).toBe('GET');
        expect(captured?.data).toEqual({ id: '42', verbose: true });
    });

    it('binds parameterized tools through the supplied argument resolvers', async () => {
        class Controller {
            @toolMapping({ name: 'get_order', readOnly: true })
            getOrder(id: string): unknown {
                return { id };
            }
        }
        function entries() {
            const method = new RouteHandlerMethod(new Controller(), 'getOrder');
            method.parameters = [PARAMETERS[0] as MethodParameter];
            return [{ mapping: mapping('/orders/:id'), handlerMethod: method }];
        }

        const registry = MCPToolRegistry.from(table(entries()), {
            argumentResolvers: [new PathValueMethodArgumentResolver()],
        });
        expect(await registry.call('get_order', { id: '42' })).toEqual({ id: '42' });

        const unbound = MCPToolRegistry.from(table(entries()));
        await expect(unbound.call('get_order', { id: '42' })).rejects.toThrow(/argument resolvers/u);
    });

    it('does not mutate the dispatcher handler when binding resolvers', async () => {
        class Controller {
            @toolMapping({ name: 'get_order', readOnly: true })
            getOrder(id: string): unknown {
                return { id };
            }
        }
        const method = new RouteHandlerMethod(new Controller(), 'getOrder');
        method.parameters = [PARAMETERS[0] as MethodParameter];

        const registry = MCPToolRegistry.from(table([{ mapping: mapping('/orders/:id'), handlerMethod: method }]), {
            argumentResolvers: [new PathValueMethodArgumentResolver()],
        });

        expect(await registry.call('get_order', { id: '42' })).toEqual({ id: '42' });
        // The shared handler keeps its own (unset) chain; HTTP binding is untouched.
        expect(method.argumentResolvers).toBeUndefined();
    });

    it('binds excluded request-context parameters during calls without exposing them in the schema', async () => {
        class ContextController {
            @getMapping('/context')
            @toolMapping({ name: 'inspect_context', readOnly: true })
            @parameters({ route: routeValue(), signal: requestSignalValue() })
            inspect(route: Route, signal?: AbortSignal): unknown {
                return {
                    path: route.path,
                    method: route.method,
                    signal: signal !== undefined,
                };
            }
        }
        const method = new RouteHandlerMethod(new ContextController(), 'inspect');
        method.parameters = resolveParameters(
            ContextController.prototype,
            'inspect',
            ContextController.prototype.inspect
        );
        const registry = MCPToolRegistry.from(table([{ mapping: mapping('/context'), handlerMethod: method }]), {
            argumentResolvers: [],
        });

        expect((await registry.listTools())[0]?.inputSchema).toEqual({
            type: 'object',
            properties: {},
        });

        const controller = new AbortController();
        await expect(registry.call('inspect_context', {}, { signal: controller.signal })).resolves.toEqual({
            path: '/context',
            method: 'GET',
            signal: true,
        });
    });

    it('merges every body parameter into the reconstructed body', async () => {
        class Controller {
            @toolMapping({ name: 'update_address' })
            updateAddress(city: string, zip: string): unknown {
                return { city, zip };
            }
        }
        const method = new RouteHandlerMethod(new Controller(), 'updateAddress');
        method.parameters = [
            new MethodParameter(
                MethodParameterType.BODY,
                'address.city',
                true,
                null,
                undefined,
                null,
                undefined,
                'city'
            ),
            new MethodParameter(MethodParameterType.BODY, 'address.zip', true, null, undefined, null, undefined, 'zip'),
        ];

        const registry = MCPToolRegistry.from(table([{ mapping: mapping('/orders'), handlerMethod: method }]), {
            argumentResolvers: [new NodeBodyValueMethodArgumentResolver()],
        });

        expect(await registry.call('update_address', { city: 'Oslo', zip: '0150' })).toEqual({
            city: 'Oslo',
            zip: '0150',
        });
    });

    it('normalizes ModelAndView and response-entity results', async () => {
        class Controller {
            @toolMapping({ name: 'model', readOnly: true })
            model(): unknown {
                return null;
            }

            @toolMapping({ name: 'entity', readOnly: true })
            entity(): unknown {
                return null;
            }

            @toolMapping({ name: 'plain', readOnly: true })
            plain(): unknown {
                return null;
            }
        }
        const modelRegistry = MCPToolRegistry.from(
            table([
                {
                    mapping: mapping('/model'),
                    handlerMethod: handlerMethod(
                        new Controller(),
                        'model',
                        [],
                        () => new ModelAndView('v', { value: 1 })
                    ),
                },
            ])
        );
        expect(await modelRegistry.call('model')).toEqual({ value: 1 });

        const entityRegistry = MCPToolRegistry.from(
            table([
                {
                    mapping: mapping('/entity'),
                    handlerMethod: handlerMethod(new Controller(), 'entity', [], () =>
                        ResponseEntity.created({ id: 'x' })
                    ),
                },
            ])
        );
        expect(await entityRegistry.call('entity')).toEqual({ id: 'x' });

        // A plain payload that happens to carry `status`/`body` is not an
        // entity and must survive unchanged.
        const plainRegistry = MCPToolRegistry.from(
            table([
                {
                    mapping: mapping('/plain'),
                    handlerMethod: handlerMethod(new Controller(), 'plain', [], () => ({
                        status: 'active',
                        body: 'kept',
                    })),
                },
            ])
        );
        expect(await plainRegistry.call('plain')).toEqual({ status: 'active', body: 'kept' });
    });

    it('emits one GenAI span per call', async () => {
        const exporter = new InMemorySpanExporter();
        const provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
        trace.setGlobalTracerProvider(provider);
        try {
            class Controller {
                @toolMapping({ name: 'get_order', readOnly: true })
                getOrder(): unknown {
                    return null;
                }
            }
            const registry = MCPToolRegistry.from(
                table([
                    {
                        mapping: mapping('/orders/:id'),
                        handlerMethod: handlerMethod(new Controller(), 'getOrder', PARAMETERS, () => ({ ok: true })),
                    },
                ])
            );
            await registry.call('get_order', { id: '7' }, { callId: 'call-1', source: 'http' });

            const spans = exporter.getFinishedSpans();
            expect(spans.map((span) => span.name)).toEqual(['execute_tool get_order']);
            expect(spans[0]?.attributes['gen_ai.tool.name']).toBe('get_order');
            expect(spans[0]?.attributes['gen_ai.tool.call.id']).toBe('call-1');
            expect(spans[0]?.attributes['gen_ai.tool.call.source']).toBe('http');
        } finally {
            trace.disable();
            await provider.shutdown();
        }
    });

    it('carries an A2UI model through tool results', async () => {
        const messages = [{ version: '1.0', createSurface: { surfaceId: 'orders', catalogId: 'ndigo-ui' } }];
        class Controller {
            @toolMapping({ name: 'render_surface', readOnly: true })
            renderSurface(): unknown {
                return null;
            }
        }
        const registry = MCPToolRegistry.from(
            table([
                {
                    mapping: mapping('/surface'),
                    handlerMethod: handlerMethod(
                        new Controller(),
                        'renderSurface',
                        [],
                        () => new ModelAndView('a2ui', { messages })
                    ),
                },
            ])
        );
        expect(await registry.call('render_surface')).toEqual({ messages });
    });

    it('reports an unknown tool', async () => {
        const registry = MCPToolRegistry.from(table([]));
        await expect(registry.call('missing')).rejects.toThrow("unknown or unavailable MCP tool 'missing'");
    });

    it('refuses a call when the authorize policy denies it, without invoking the handler', async () => {
        let invoked = false;
        class Controller {
            @toolMapping({ name: 'delete_order' })
            deleteOrder(): unknown {
                return null;
            }
        }
        const registry = MCPToolRegistry.from(
            table([
                {
                    mapping: mapping('/orders/:id', 'DELETE'),
                    handlerMethod: handlerMethod(new Controller(), 'deleteOrder', PARAMETERS, () => {
                        invoked = true;
                        return { ok: true };
                    }),
                },
            ]),
            { authorize: (call) => call.tool.name !== 'delete_order' }
        );

        await expect(registry.call('delete_order', { id: '1' })).rejects.toThrow(
            "MCP tool 'delete_order' denied by policy"
        );
        expect(invoked).toBe(false);
    });

    it('passes the call to authorize and awaits async policies', async () => {
        const seen: MCPToolCall[] = [];
        class Controller {
            @toolMapping({ name: 'get_order', readOnly: true })
            getOrder(): unknown {
                return null;
            }
        }
        const registry = MCPToolRegistry.from(
            table([
                {
                    mapping: mapping('/orders/:id'),
                    handlerMethod: handlerMethod(new Controller(), 'getOrder', PARAMETERS, () => ({ ok: true })),
                },
            ]),
            {
                authorize: async (call) => {
                    seen.push(call);
                    return true;
                },
            }
        );

        await registry.call('get_order', { id: '7' }, { callId: 'call-9' });
        expect(seen).toHaveLength(1);
        expect(seen[0]?.tool.name).toBe('get_order');
        expect(seen[0]?.args).toEqual({ id: '7' });
        expect(seen[0]?.callId).toBe('call-9');
        expect(seen[0]?.confirm).toBeUndefined();
    });

    it('withholds a confirmed call unless an authorize policy accepts it', async () => {
        class Controller {
            @toolMapping({ name: 'buy_credits' })
            buyCredits(): unknown {
                return null;
            }
        }
        const source = table([
            {
                mapping: mapping('/credits', 'POST'),
                handlerMethod: handlerMethod(new Controller(), 'buyCredits', [], () => ({ bought: true })),
            },
        ]);
        const confirm = (call: MCPToolCall): string | undefined =>
            call.args['amount'] === undefined ? undefined : 'Charges the card for 1,000 credits';

        const withholding = MCPToolRegistry.from(source, { confirm });
        const denial = await withholding.call('buy_credits', { amount: 20 }).catch((error: unknown) => error);
        expect(denial).toBeInstanceOf(MCPToolDeniedError);
        expect((denial as MCPToolDeniedError).confirm).toBe('Charges the card for 1,000 credits');
        expect((denial as Error).message).toContain('Needs a person: Charges the card for 1,000 credits');

        const accepting = MCPToolRegistry.from(source, {
            confirm,
            authorize: (call) => call.confirm === 'Charges the card for 1,000 credits',
        });
        expect(await accepting.call('buy_credits', { amount: 20 })).toEqual({ bought: true });
        expect(await withholding.call('buy_credits', {})).toEqual({ bought: true });
    });

    it('redacts declared secret result fields with the shared sentinel', async () => {
        class Controller {
            @toolMapping({ name: 'login', readOnly: true, secret: ['accessToken', 'profile.number'] })
            login(): unknown {
                return null;
            }
        }
        const registry = MCPToolRegistry.from(
            table([
                {
                    mapping: mapping('/login'),
                    handlerMethod: handlerMethod(new Controller(), 'login', [], () => ({
                        accessToken: 'tok_123',
                        user: 'ada',
                        profile: { number: '4111', name: 'Ada' },
                        sessions: [{ token: 'tok_abc' }],
                    })),
                },
            ])
        );

        expect(await registry.call('login')).toEqual({
            accessToken: REDACTED_VALUE,
            user: 'ada',
            profile: { number: REDACTED_VALUE, name: 'Ada' },
            sessions: [{ token: 'tok_abc' }],
        });
    });

    it('marks a policy refusal on the call span', async () => {
        const exporter = new InMemorySpanExporter();
        const provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
        trace.setGlobalTracerProvider(provider);
        try {
            class Controller {
                @toolMapping({ name: 'get_order', readOnly: true })
                getOrder(): unknown {
                    return null;
                }
            }
            const registry = MCPToolRegistry.from(
                table([
                    {
                        mapping: mapping('/orders/:id'),
                        handlerMethod: handlerMethod(new Controller(), 'getOrder', PARAMETERS, () => ({ ok: true })),
                    },
                ]),
                { authorize: () => false }
            );
            await expect(registry.call('get_order', { id: '7' })).rejects.toThrow(MCPToolDeniedError);

            const spans = exporter.getFinishedSpans();
            expect(spans[0]?.attributes['gen_ai.tool.call.denied']).toBe(true);
            expect(spans[0]?.status.code).toBe(SpanStatusCode.UNSET);
        } finally {
            trace.disable();
            await provider.shutdown();
        }
    });

    it('refuses to project an @authenticated tool handler without an authorize policy', () => {
        // Route guards never run for tool calls (the registry invokes the
        // handler directly), so auth-decorated handlers must not project into
        // an unguarded registry.
        class GuardedController {
            @authenticated
            @toolMapping({ name: 'get_order', readOnly: true })
            getOrder(): unknown {
                return { id: 1 };
            }
        }
        const source = table([
            { mapping: mapping('/orders/:id'), handlerMethod: handlerMethod(new GuardedController(), 'getOrder', []) },
        ]);
        expect(() => MCPToolRegistry.from(source)).toThrow(/route guards/);

        @authenticated
        class GuardedClass {
            @toolMapping({ name: 'get_order', readOnly: true })
            getOrder(): unknown {
                return { id: 1 };
            }
        }
        expect(() =>
            MCPToolRegistry.from(
                table([
                    {
                        mapping: mapping('/orders/:id'),
                        handlerMethod: handlerMethod(new GuardedClass(), 'getOrder', []),
                    },
                ])
            )
        ).toThrow(/get_order/);
    });

    it('projects an @authorized tool handler only with an authorize policy', async () => {
        class RoleGuardedController {
            @authorized('admin')
            @toolMapping({ name: 'audit_orders', readOnly: true })
            auditOrders(): unknown {
                return { audited: true };
            }
        }
        const source = table([
            {
                mapping: mapping('/orders/audit'),
                handlerMethod: handlerMethod(new RoleGuardedController(), 'auditOrders', [], () => ({ audited: true })),
            },
        ]);
        expect(() => MCPToolRegistry.from(source)).toThrow(/route guards/);
        const registry = MCPToolRegistry.from(source, { authorize: () => true });
        expect((await registry.listTools()).map((tool) => tool.name)).toEqual(['audit_orders']);
        expect(await registry.call('audit_orders')).toEqual({ audited: true });
    });
});
