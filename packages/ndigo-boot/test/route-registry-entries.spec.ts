/**
 */
import { describe, test, expect } from 'vitest';
import { routeMapping } from '@ndigo/dispatcher';
import { configuration, entry } from '@ndigo/context';
import { whenProfile } from '@ndigo/core';
import { ApplicationBuilder } from '../src/index';
import type { RouteRegistry } from '@ndigo/router';

describe('routeRegistry entries', () => {
    test('an @entry()-registered controller appears in the registry', async () => {
        @routeMapping('/hello')
        class HelloController {
            @routeMapping('/')
            hello(): string {
                return 'hello';
            }

            @routeMapping('/echo')
            echo(): string {
                return 'echo';
            }
        }

        @configuration
        class AppConfiguration {
            @entry()
            helloController(): HelloController {
                return new HelloController();
            }
        }

        const context = await new ApplicationBuilder([AppConfiguration]).run();
        const routes = context.getValue<RouteRegistry>('routeRegistry');
        const patterns = [...routes.entries()].map(([, definition]) => definition.pattern);

        expect(patterns).toContain('/hello');
        expect(patterns).toContain('/hello/echo');
        expect(routes.get('hello.index')?.pattern).toBe('/hello');
        expect(routes.get('hello.echo')?.pattern).toBe('/hello/echo');
        context.close();
    });

    test('a controller that is both a builder source and an entry is not registered twice', async () => {
        @routeMapping('/orders')
        class OrdersController {
            @routeMapping('/{id}')
            byId(): string {
                return 'order';
            }
        }

        @configuration
        class AppConfiguration {
            @entry()
            ordersController(): OrdersController {
                return new OrdersController();
            }
        }

        const context = await new ApplicationBuilder([AppConfiguration, OrdersController]).run();
        const routes = context.getValue<RouteRegistry>('routeRegistry');
        const keys = [...routes.keys()];

        expect(keys.filter((key) => key === 'orders.byId')).toHaveLength(1);
        expect(routes.get('orders.byId')?.pattern).toBe('/orders/{id}');
        expect(routes.get('orders.byId')?.url({ id: '42' })).toBe('/orders/42');
        context.close();
    });

    test('an entry gated inactive by a profile condition stays out of the registry', async () => {
        @routeMapping('/internal')
        class InternalController {}

        @configuration
        class AppConfiguration {
            @whenProfile('prod')
            @entry()
            internalController(): InternalController {
                return new InternalController();
            }
        }

        const context = await new ApplicationBuilder([AppConfiguration]).run();
        const routes = context.getValue<RouteRegistry>('routeRegistry');
        const patterns = [...routes.entries()].map(([, definition]) => definition.pattern);

        expect(patterns).not.toContain('/internal');
        expect(context.hasValue('internalController')).toBe(false);
        context.close();
    });

    test('factory bookkeeping properties do not break the scan', async () => {
        @routeMapping('/greet')
        class GreetController {
            @routeMapping('/')
            greet(): string {
                return 'hi';
            }
        }

        @configuration
        class AppConfiguration {
            @entry()
            greetController(): GreetController {
                return new GreetController();
            }
        }

        // The context carries non-entry own properties (e.g. `processors`);
        // resolving them yields undefined and the scan skips them.
        const context = await new ApplicationBuilder([AppConfiguration]).run();
        const routes = context.getValue<RouteRegistry>('routeRegistry');
        expect(routes.get('greet.index')?.pattern).toBe('/greet');
        context.close();
    });
});
