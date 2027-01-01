/**
 * Tool projection: names, descriptions, JSON Schemas, read-only, and flags.
 */
import {
    attributeValue,
    getMapping,
    MethodParameter,
    MethodParameterType,
    parameters,
    pathValue,
    pathVariable,
    queryValue,
    requestSessionValue,
    requestSignalValue,
    resolveParameters,
    routeValue,
    toolMapping,
} from '@ndigo/dispatcher';
import { whenFeature } from '@ndigo/flags';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { projectTools } from '../src/project';
import { handlerMethod, mapping, table } from './_fixtures';

describe('projectTools', () => {
    it('projects @toolMapping handlers from dispatch metadata', () => {
        class OrdersController {
            @toolMapping({ name: 'get_order', description: 'Read one order', readOnly: true, ui: 'ui://orders' })
            @parameters({ id: pathValue(), verbose: queryValue('verbose') })
            getOrder(_args: unknown): unknown {
                return { ok: true };
            }
        }

        const method = handlerMethod(new OrdersController(), 'getOrder', [
            new MethodParameter(MethodParameterType.PATH, 'id', true, null, undefined, null, undefined, 'id'),
            new MethodParameter(
                MethodParameterType.QUERY,
                'verbose',
                false,
                null,
                { source: String, target: Boolean },
                null,
                undefined,
                'verbose'
            ),
        ]);
        const tools = projectTools(table([{ mapping: mapping('/orders/:id'), handlerMethod: method }]));

        expect(tools).toHaveLength(1);
        expect(tools[0]?.descriptor.name).toBe('get_order');
        expect(tools[0]?.descriptor.description).toBe('Read one order');
        expect(tools[0]?.descriptor.inputSchema).toEqual({
            type: 'object',
            properties: {
                id: { type: 'string' },
                verbose: { type: 'boolean' },
            },
            required: ['id'],
        });
        expect(tools[0]?.readOnly).toBe(true);
        expect(tools[0]?.descriptor._meta).toEqual({ ui: { resourceUri: 'ui://orders' } });
    });

    it('projects tool-side UI visibility beside the resource URI', () => {
        class OrdersController {
            @toolMapping({
                name: 'get_order',
                readOnly: true,
                ui: { resourceUri: 'ui://orders/catalogue', visibility: ['app'] },
            })
            getOrder(): unknown {
                return { ok: true };
            }
        }
        const tools = projectTools(
            table([
                {
                    mapping: mapping('/orders/:id'),
                    handlerMethod: handlerMethod(new OrdersController(), 'getOrder', []),
                },
            ])
        );
        expect(tools[0]?.descriptor._meta).toEqual({
            ui: { resourceUri: 'ui://orders/catalogue', visibility: ['app'] },
        });
    });

    it('marks path variables required even when the extractor is optional', () => {
        // `pathVariable()` defaults `required: false` because the HTTP router
        // guarantees the value; a tool caller does not, so the schema must say
        // the argument is mandatory.
        class OrdersController {
            @toolMapping({ name: 'get_order', readOnly: true })
            @parameters({ id: pathValue() })
            getOrder(_args: unknown): unknown {
                return { ok: true };
            }
        }
        const method = handlerMethod(new OrdersController(), 'getOrder', [
            new MethodParameter(MethodParameterType.PATH, 'id', false, null, undefined, null, undefined, 'id'),
        ]);
        const tools = projectTools(table([{ mapping: mapping('/orders/:id'), handlerMethod: method }]));

        expect(tools[0]?.descriptor.inputSchema).toEqual({
            type: 'object',
            properties: { id: { type: 'string' } },
            required: ['id'],
        });
    });

    it('omits request-context bindings from the input schema', () => {
        class OrdersController {
            @getMapping('/orders/:id')
            @toolMapping({ name: 'get_order', readOnly: true })
            @parameters({
                id: pathVariable(),
                verbose: queryValue('verbose'),
                route: routeValue(),
                principal: requestSessionValue('principal', { required: true }),
                signal: requestSignalValue(),
                tenant: attributeValue('tenant', { required: true }),
            })
            getOrder(
                id: string,
                verbose?: string,
                route?: unknown,
                principal?: unknown,
                signal?: unknown,
                tenant?: unknown
            ): unknown {
                void [id, verbose, route, principal, signal, tenant];
                return { ok: true };
            }
        }
        const controller = new OrdersController();
        const resolvedParameters = resolveParameters(
            OrdersController.prototype,
            'getOrder',
            OrdersController.prototype.getOrder
        );
        const tools = projectTools(
            table([
                {
                    mapping: mapping('/orders/:id'),
                    handlerMethod: handlerMethod(controller, 'getOrder', resolvedParameters),
                },
            ])
        );

        expect(tools[0]?.descriptor.inputSchema).toEqual({
            type: 'object',
            properties: {
                id: { type: 'string' },
                verbose: { type: 'string' },
            },
            required: ['id'],
        });
    });

    it('maps the consequential hint to destructiveHint', () => {
        class OrdersController {
            @toolMapping({ name: 'delete_order', consequential: true })
            remove(): unknown {
                return { ok: true };
            }
        }

        const tools = projectTools(
            table([
                { mapping: mapping('/orders/:id'), handlerMethod: handlerMethod(new OrdersController(), 'remove', []) },
            ])
        );
        expect(tools[0]?.descriptor.annotations).toEqual({ readOnlyHint: false, destructiveHint: true });
    });

    it('projects a neutral mutation and idempotence', () => {
        class OrdersController {
            @toolMapping({ name: 'append_note', consequential: false, idempotent: true })
            append(): unknown {
                return { ok: true };
            }
        }

        const tools = projectTools(
            table([{ mapping: mapping('/notes'), handlerMethod: handlerMethod(new OrdersController(), 'append', []) }])
        );
        expect(tools[0]?.descriptor.annotations).toEqual({
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: true,
        });
    });

    it('derives a snake_case name and a route description by default', () => {
        class OrdersController {
            @toolMapping()
            listOrders(): unknown {
                return [];
            }
        }

        const tools = projectTools(
            table([
                { mapping: mapping('/orders'), handlerMethod: handlerMethod(new OrdersController(), 'listOrders', []) },
            ])
        );
        expect(tools[0]?.descriptor).toEqual({
            name: 'list_orders',
            description: 'GET /orders',
            inputSchema: { type: 'object', properties: {} },
            annotations: { readOnlyHint: false },
        });
        expect(tools[0]?.readOnly).toBe(false);
    });

    it('carries the zod schema from validatedBy', () => {
        class OrdersController {
            @toolMapping({ name: 'create_order' })
            create(): unknown {
                return {};
            }
        }

        const schema = z.object({ note: z.string() });
        const body = new MethodParameter(
            MethodParameterType.BODY,
            'body',
            true,
            null,
            undefined,
            null,
            undefined,
            'body',
            undefined,
            schema
        );
        const tools = projectTools(
            table([
                {
                    mapping: mapping('/orders', 'POST'),
                    handlerMethod: handlerMethod(new OrdersController(), 'create', [body]),
                },
            ])
        );
        expect(tools[0]?.descriptor.inputSchema).toEqual({
            type: 'object',
            properties: {
                body: {
                    type: 'object',
                    properties: { note: { type: 'string' } },
                    required: ['note'],
                },
            },
            required: ['body'],
        });
    });

    it('records the @whenFeature gate', () => {
        class OrdersController {
            @toolMapping({ name: 'export_orders' })
            @whenFeature('orders.export')
            export(): unknown {
                return null;
            }
        }

        const tools = projectTools(
            table([
                {
                    mapping: mapping('/orders/export'),
                    handlerMethod: handlerMethod(new OrdersController(), 'export', []),
                },
            ])
        );
        expect(tools[0]?.feature).toBe('orders.export');
    });

    it('rejects duplicate tool names', () => {
        class First {
            @toolMapping({ name: 'search' })
            run(): unknown {
                return null;
            }
        }
        class Second {
            @toolMapping({ name: 'search' })
            run(): unknown {
                return null;
            }
        }
        expect(() =>
            projectTools(
                table([
                    { mapping: mapping('/a'), handlerMethod: handlerMethod(new First(), 'run', []) },
                    { mapping: mapping('/b'), handlerMethod: handlerMethod(new Second(), 'run', []) },
                ])
            )
        ).toThrow(/duplicate MCP tool name 'search'/u);
    });
});
