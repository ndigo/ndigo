import { describe, expect, test } from 'vitest';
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
});
