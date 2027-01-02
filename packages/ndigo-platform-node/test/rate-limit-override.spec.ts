/**
 * The platform mapping honors a `RATE_LIMITER` entry override: its
 * rate-limit interceptor resolves the entry late, so an app's shared/probe
 * limiter decides `@rateLimit` routes without mutating the mapping.
 */
// @vitest-environment node
import { describe, expect, test } from 'vitest';
import { configuration, entry, MetadataConfigApplicationContext } from '@ndigo/context';
import { getMapping, HANDLER_MAPPING, requestMapping } from '@ndigo/dispatcher';
import { RATE_LIMITER, type RateLimiter, type RateLimitPolicy, type RateLimitResult } from '@ndigo/rate-limit';
import { NodeAutoConfiguration } from '../src/node-auto-configuration';
import { NodeDispatcher } from '../src/node-dispatcher';
import { NodeHTTPServerAdapter } from '../src/node-http-server-adapter';
import { RateLimitRouteHandlerInterceptor, rateLimit } from '../src/rate-limit-interceptor';

@requestMapping('/')
class LimitedController {
    @rateLimit({ limit: 100, windowMs: 60_000 })
    @requestMapping('/limited')
    limited() {
        return { ok: true };
    }
}

describe('RATE_LIMITER entry override', () => {
    test('the default mapping enforces the registered limiter decision without interceptor mutation', async () => {
        const calls: { readonly key: string; readonly policy: RateLimitPolicy }[] = [];
        const probe: RateLimiter = {
            kind: 'probe',
            async consume(key: string, policy: RateLimitPolicy): Promise<RateLimitResult> {
                calls.push({ key, policy });
                return calls.length === 1
                    ? { allowed: true, retryAfterMs: 0 }
                    : { allowed: false, retryAfterMs: 5_000 };
            },
        };

        @configuration
        class OverrideRateLimiterConfiguration {
            @entry(RATE_LIMITER)
            rateLimiter(): RateLimiter {
                return probe;
            }
        }

        const context = new MetadataConfigApplicationContext('rate-limit-entry-override');
        context.register(NodeAutoConfiguration);
        context.register(OverrideRateLimiterConfiguration);
        context.setValue('limitedController', new LimitedController());
        context.refresh();

        const mapping = context.getValue<{ interceptors: unknown[] }>(HANDLER_MAPPING);
        const interceptorsBefore = [...mapping.interceptors];
        expect(interceptorsBefore.some((interceptor) => interceptor instanceof RateLimitRouteHandlerInterceptor)).toBe(
            true
        );

        const dispatcher = context.getValue<NodeDispatcher>('dispatcher');
        const adapter = new NodeHTTPServerAdapter(dispatcher);
        await adapter.listen(0, '127.0.0.1');
        const base = `http://127.0.0.1:${(adapter.server as { address(): { port: number } }).address().port}`;
        try {
            const first = await fetch(`${base}/limited`);
            expect(first.status).toBe(200);
            expect(await first.json()).toEqual({ ok: true });

            const second = await fetch(`${base}/limited`);
            expect(second.status).toBe(429);
            expect(second.headers.get('retry-after')).toBe('5');

            expect(calls).toHaveLength(2);
            expect(calls[0]?.key).toMatch(/^\/limited:/u);
            expect(calls[0]?.policy).toEqual({ limit: 100, windowMs: 60_000 });
            expect(calls.map((call) => call.key)).toEqual([calls[0]?.key, calls[0]?.key]);

            // The app registered only the entry; it never touched the chain.
            expect(mapping.interceptors).toHaveLength(interceptorsBefore.length);
            for (const [index, interceptor] of interceptorsBefore.entries()) {
                expect(mapping.interceptors[index]).toBe(interceptor);
            }
        } finally {
            await adapter.close();
            context.close();
        }
    });
});
