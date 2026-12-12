/**
 * `@ndigo/advice` chain invocation.
 *
 * The pass-through row is the common case; the retry row has an interceptor
 * that calls `next()` three times, which is where a per-call closure is paid
 * repeatedly.
 */
import { test } from 'vitest';
import { invokeChain } from '../src/chain';
import type { MethodInterceptor, MethodInvocation } from '../src/interceptor';
import { benchName, sink } from '../../../benchmarks/lib/verify';

const BATCH = 10_000;
const retain = sink;
const invocation = {} as MethodInvocation;

function interceptor(nextCalls: number): MethodInterceptor {
    return {
        invoke: (_invocation, next) => {
            let result: unknown;
            for (let index = 0; index < nextCalls; index++) result = next();
            return result;
        },
    };
}

test('invokeChain — pass-through, 5 interceptors', async ({ bench }) => {
    const chain = Array.from({ length: 5 }, () => interceptor(1));
    await bench(benchName('invoke', BATCH), () => {
        for (let index = 0; index < BATCH; index++) retain(invokeChain(chain, invocation, () => index));
    }).run();
});

test('invokeChain — outer interceptor retries next() 3×', async ({ bench }) => {
    const chain = [interceptor(3), interceptor(1), interceptor(1)];
    await bench(benchName('retry chain', BATCH), () => {
        for (let index = 0; index < BATCH; index++) retain(invokeChain(chain, invocation, () => index));
    }).run();
});
