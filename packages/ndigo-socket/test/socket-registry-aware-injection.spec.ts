/**
 * The declared aware binding: `AsSocketSessionRegistryAware` carries the
 * `SOCKET_SESSION_REGISTRY` marker, and the context processor injects the
 * bound registry through `setSocketSessionRegistry` without any hard-coded
 * token in context.
 */
import { describe, expect, test } from 'vitest';
import { GenericApplicationContext, ApplicationContextAwareProcessor } from '@ndigo/context';
import {
    AsSocketSessionRegistryAware,
    type SocketSessionRegistry,
    type SocketSessionRegistryAware,
} from '../src/socket-session-registry';
import { SOCKET_SESSION_REGISTRY } from '../src/context-tokens';

const registry = { kind: 'in-memory' } as unknown as SocketSessionRegistry;

describe('socket-session-registry aware injection', () => {
    test('the processor injects the bound registry through the declared binding', () => {
        const context = new GenericApplicationContext('socket-aware');
        context.setValue(SOCKET_SESSION_REGISTRY, registry);
        // The mixin stores the injected registry on `socketSessionRegistry`;
        // the exported interface type carries only the setter.
        const service = new (AsSocketSessionRegistryAware(class {}))() as SocketSessionRegistryAware & {
            socketSessionRegistry: SocketSessionRegistry | null;
        };
        new ApplicationContextAwareProcessor(context).processBeforeInitialization('service', service);
        expect(service.socketSessionRegistry).toBe(registry);
    });

    test('an unbound registry leaves the mixin default in place', () => {
        const context = new GenericApplicationContext('socket-aware-empty');
        const service = new (AsSocketSessionRegistryAware(class {}))() as SocketSessionRegistryAware & {
            socketSessionRegistry: SocketSessionRegistry | null;
        };
        new ApplicationContextAwareProcessor(context).processBeforeInitialization('service', service);
        expect(service.socketSessionRegistry).toBeNull();
    });
});
