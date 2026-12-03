/**
 * The declared aware binding (AD-124): `AsRateLimiterAware` carries the
 * `RATE_LIMITER` marker, and the context processor injects the bound limiter
 * through `setRateLimiter` without any hard-coded token in context.
 */
import { describe, expect, test } from 'vitest';
import { GenericApplicationContext, ApplicationContextAwareProcessor } from '@ndigo/context';
import { AsRateLimiterAware, type RateLimiter, type RateLimiterAware } from '../src/rate-limiter';
import { RATE_LIMITER } from '../src/context-tokens';

const limiter = { kind: 'fixed-window' } as unknown as RateLimiter;

describe('rate-limiter aware injection', () => {
    test('the processor injects the bound limiter through the declared binding', () => {
        const context = new GenericApplicationContext('rate-limit-aware');
        context.setValue(RATE_LIMITER, limiter);
        // The mixin stores the injected limiter on `rateLimiter`; the
        // exported interface type carries only the setter.
        const service = new (AsRateLimiterAware(class {}))() as RateLimiterAware & { rateLimiter: RateLimiter | null };
        new ApplicationContextAwareProcessor(context).processBeforeInitialization('service', service);
        expect(service.rateLimiter).toBe(limiter);
    });

    test('an unbound limiter leaves the mixin default in place', () => {
        const context = new GenericApplicationContext('rate-limit-aware-empty');
        const service = new (AsRateLimiterAware(class {}))() as RateLimiterAware & { rateLimiter: RateLimiter | null };
        new ApplicationContextAwareProcessor(context).processBeforeInitialization('service', service);
        expect(service.rateLimiter).toBeNull();
    });
});
