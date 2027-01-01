/**
 * Response-transform phase: a route-handler interceptor wraps a plain handler
 * result in a ModelAndView before the dispatcher renders it.
 */
import { describe, expect, test, beforeEach } from 'vitest';
import type { Route } from '@ndigo/router';
import {
    MetadataConfigApplicationContext,
    configuration,
    entry,
    ApplicationContextAwareProcessor,
} from '@ndigo/context';
import { AbstractDispatcher } from '../src/dispatcher';
import { ModelAndView } from '../src/model-and-view';
import { RadixMetadataHandlerMapping } from '../src/route-handler-mapping';
import { routeMapping } from '../src/route-mapping';
import type { RouteHandlerInterceptor } from '../src/route-handler-interceptor';
import { TestErrorResolver, TestViewResolver, renderSpy } from './test-strategies';

describe('RouteHandlerInterceptor.transformResult', () => {
    let dispatcher: AbstractDispatcher;

    beforeEach(() => {
        renderSpy.mockClear();
        dispatcher = new AbstractDispatcher();
    });

    test('replaces a plain JSON handler result with a ModelAndView before rendering', async () => {
        const seen: unknown[] = [];
        const wrapper: RouteHandlerInterceptor = {
            preHandle: () => true,
            postHandle: () => undefined,
            completeHandle: () => undefined,
            transformResult: (_route, _handler, result) => {
                seen.push(result);
                return new ModelAndView('wrapped', result as object);
            },
        };

        @routeMapping('/test')
        class ItemsController {
            @routeMapping('/items')
            list() {
                return { items: ['a', 'b'] };
            }
        }

        @configuration
        class TestConfig {
            @entry() controller() {
                return new ItemsController();
            }
            @entry() viewResolver() {
                return new TestViewResolver();
            }
            @entry() errorResolver() {
                return new TestErrorResolver();
            }
            @entry() handlerMappings() {
                const mapping = new RadixMetadataHandlerMapping();
                mapping.interceptors.push(wrapper);
                return [mapping];
            }
        }

        const context = new MetadataConfigApplicationContext('test');
        context.addProcessor(new ApplicationContextAwareProcessor(context));
        context.register(TestConfig);
        dispatcher.initStrategies(context);

        await dispatcher.dispatch({
            path: '/test/items',
            params: {},
            data: {},
            attributes: {},
            length: 2,
            0: { name: 'test', raw: 'test', data: null },
            1: { name: 'items', raw: 'items', data: null },
        } as unknown as Route);

        expect(seen).toEqual([{ items: ['a', 'b'] }]);
        expect(renderSpy).toHaveBeenCalledTimes(1);
        expect(renderSpy.mock.calls[0]?.[0]).toEqual({ items: ['a', 'b'] });
    });
});
