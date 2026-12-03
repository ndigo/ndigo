/**
 * The declared aware binding: `AsCacheManagerAware` carries the
 * `CACHE_MANAGER` marker, and the context processor injects the bound manager
 * through `setCacheManager` without any hard-coded token in context.
 */
import { describe, expect, test } from 'vitest';
import { GenericApplicationContext, ApplicationContextAwareProcessor } from '@ndigo/context';
import { AsCacheManagerAware, type CacheManager, type CacheManagerAware } from '../src/cache-manager';
import { CACHE_MANAGER } from '../src/context-tokens';

const manager = { kind: 'memory' } as unknown as CacheManager;

describe('cache-manager aware injection', () => {
    test('the processor injects the bound manager through the declared binding', () => {
        const context = new GenericApplicationContext('cache-aware');
        context.setValue(CACHE_MANAGER, manager);
        // The mixin stores the injected manager on `cacheManager`; the
        // exported interface type carries only the setter.
        const service = new (AsCacheManagerAware(class {}))() as CacheManagerAware & {
            cacheManager: CacheManager | null;
        };
        new ApplicationContextAwareProcessor(context).processBeforeInitialization('service', service);
        expect(service.cacheManager).toBe(manager);
    });

    test('an unbound manager leaves the mixin default in place', () => {
        const context = new GenericApplicationContext('cache-aware-empty');
        const service = new (AsCacheManagerAware(class {}))() as CacheManagerAware & {
            cacheManager: CacheManager | null;
        };
        new ApplicationContextAwareProcessor(context).processBeforeInitialization('service', service);
        expect(service.cacheManager).toBeNull();
    });
});
