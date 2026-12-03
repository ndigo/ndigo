/**
 * The declared aware binding (AD-124): `AsLockDriverAware` carries the
 * `LOCK_DRIVER` marker, and the context processor injects the bound driver
 * through `setLockDriver` without any hard-coded token in context.
 */
import { describe, expect, test } from 'vitest';
import { GenericApplicationContext, ApplicationContextAwareProcessor } from '@ndigo/context';
import { AsLockDriverAware, type LockDriver, type LockDriverAware } from '../src/lock-driver';
import { LOCK_DRIVER } from '../src/context-tokens';

const driver = { kind: 'in-process' } as unknown as LockDriver;

describe('lock-driver aware injection', () => {
    test('the processor injects the bound driver through the declared binding', () => {
        const context = new GenericApplicationContext('locks-aware');
        context.setValue(LOCK_DRIVER, driver);
        // The mixin stores the injected driver on `lockDriver`; the
        // exported interface type carries only the setter.
        const service = new (AsLockDriverAware(class {}))() as LockDriverAware & { lockDriver: LockDriver | null };
        new ApplicationContextAwareProcessor(context).processBeforeInitialization('service', service);
        expect(service.lockDriver).toBe(driver);
    });

    test('an unbound driver leaves the mixin default in place', () => {
        const context = new GenericApplicationContext('locks-aware-empty');
        const service = new (AsLockDriverAware(class {}))() as LockDriverAware & { lockDriver: LockDriver | null };
        new ApplicationContextAwareProcessor(context).processBeforeInitialization('service', service);
        expect(service.lockDriver).toBeNull();
    });
});
