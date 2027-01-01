import { describe, expect, test } from 'vitest';
import type { Route } from '@ndigo/router';
import RouteHandlerExecutionChain from '../src/route-handler-execution-chain';
import type { RouteHandlerInterceptor } from '../src/route-handler-interceptor';

const interceptor = (): RouteHandlerInterceptor => ({
    preHandle: () => true,
    postHandle: () => undefined,
    completeHandle: () => undefined,
});

describe('RouteHandlerExecutionChain', () => {
    test('copying a chain keeps its interceptors and appends the supplied ones', () => {
        const first = interceptor(),
            second = interceptor(),
            extra = interceptor();
        const chain = new RouteHandlerExecutionChain({}, [first, second]);

        const copy = new RouteHandlerExecutionChain(chain, [extra]);

        expect(copy.interceptors).toEqual([first, second, extra]);
    });

    test('copying a chain without extra interceptors keeps the source order', () => {
        const first = interceptor(),
            second = interceptor();
        const chain = new RouteHandlerExecutionChain({}, [first, second]);

        expect(new RouteHandlerExecutionChain(chain).interceptors).toEqual([first, second]);
    });

    test('applyTransformResult chains replacements in registration order and keeps results on undefined', async () => {
        const order: string[] = [];
        const route = { path: '/items' } as Route;
        const first: RouteHandlerInterceptor = {
            preHandle: () => true,
            postHandle: () => undefined,
            completeHandle: () => undefined,
            transformResult: (_route, _handler, result) => {
                order.push(`first:${String((result as { step: number }).step)}`);
                return { step: (result as { step: number }).step + 1 };
            },
        };
        const second: RouteHandlerInterceptor = {
            preHandle: () => true,
            postHandle: () => undefined,
            completeHandle: () => undefined,
            transformResult: () => {
                order.push('second');
                return undefined;
            },
        };
        const third: RouteHandlerInterceptor = {
            preHandle: () => true,
            postHandle: () => undefined,
            completeHandle: () => undefined,
            transformResult: async (_route, _handler, result) => {
                order.push(`third:${String((result as { step: number }).step)}`);
                return { step: (result as { step: number }).step + 1 };
            },
        };
        const chain = new RouteHandlerExecutionChain({}, [first, second, third]);

        await expect(chain.applyTransformResult(route, { step: 1 })).resolves.toEqual({ step: 3 });
        expect(order).toEqual(['first:1', 'second', 'third:2']);
    });
});
