/**
 * The declared aware binding (AD-124): `AsHTTPAware` carries the `HTTP_CLIENT`
 * marker, and the context processor injects the bound client through
 * `setHttp` without any hard-coded token in context.
 */
import { describe, expect, test } from 'vitest';
import { GenericApplicationContext, ApplicationContextAwareProcessor } from '@ndigo/context';
import { AsHTTPAware, HTTP, type HTTPAware } from '../src/http-client';
import { HTTP_CLIENT } from '../src/context-tokens';

describe('http-client aware injection', () => {
    test('the processor injects the bound client through the declared binding', () => {
        const context = new GenericApplicationContext('http-aware');
        const client = new HTTP();
        context.setValue(HTTP_CLIENT, client);
        // The mixin stores the injected client on `http`; the exported
        // interface type carries only the setter.
        const service = new (AsHTTPAware(class {}))() as HTTPAware & { http: HTTP | null };
        new ApplicationContextAwareProcessor(context).processBeforeInitialization('service', service);
        expect(service.http).toBe(client);
    });

    test('an unbound client leaves the mixin default in place', () => {
        const context = new GenericApplicationContext('http-aware-empty');
        const service = new (AsHTTPAware(class {}))() as HTTPAware & { http: HTTP | null };
        new ApplicationContextAwareProcessor(context).processBeforeInitialization('service', service);
        expect(service.http).toBeNull();
    });
});
