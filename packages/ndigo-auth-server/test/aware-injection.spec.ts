/**
 * The declared aware bindings: the four auth `As*Aware` mixins carry their
 * typed-token markers, and the context processor injects each bound value
 * through its declared setter without any hard-coded token in context.
 */
import { describe, expect, test } from 'vitest';
import { GenericApplicationContext, ApplicationContextAwareProcessor } from '@ndigo/context';
import type { PasswordEncoder, SessionStore, UserStore } from '@ndigo/auth-core';
import { AsAuthServerAware, AsPasswordEncoderAware, AsSessionStoreAware, AsUserStoreAware } from '../src/aware';
import type { AuthServer } from '../src/server';
import { AUTH_SERVER, PASSWORD_ENCODER, SESSION_STORE, USER_STORE } from '../src/context-tokens';

const authServer = { kind: 'credentials' } as unknown as AuthServer;
const encoder = { kind: 'scrypt' } as unknown as PasswordEncoder;
const store = { kind: 'memory' } as unknown as SessionStore;
const users = { kind: 'memory' } as unknown as UserStore;

describe('auth aware injection', () => {
    test('the processor injects the bound auth server through the declared binding', () => {
        const context = new GenericApplicationContext('auth-aware');
        context.setValue(AUTH_SERVER, authServer);
        // The mixin stores the injected server on `authServer`; the exported
        // interface type carries only the setter.
        // The interface type carries only the setter; the test reads the mixin's stored field.
        const service = new (AsAuthServerAware(class {}))() as unknown as { authServer: AuthServer | null };
        new ApplicationContextAwareProcessor(context).processBeforeInitialization('service', service);
        expect(service.authServer).toBe(authServer);
    });

    test('the processor injects the bound password encoder through the declared binding', () => {
        const context = new GenericApplicationContext('auth-aware-encoder');
        context.setValue(PASSWORD_ENCODER, encoder);
        const service = new (AsPasswordEncoderAware(class {}))() as unknown as {
            passwordEncoder: PasswordEncoder | null;
        };
        new ApplicationContextAwareProcessor(context).processBeforeInitialization('service', service);
        expect(service.passwordEncoder).toBe(encoder);
    });

    test('the processor injects the bound session store through the declared binding', () => {
        const context = new GenericApplicationContext('auth-aware-store');
        context.setValue(SESSION_STORE, store);
        const service = new (AsSessionStoreAware(class {}))() as unknown as { sessionStore: SessionStore | null };
        new ApplicationContextAwareProcessor(context).processBeforeInitialization('service', service);
        expect(service.sessionStore).toBe(store);
    });

    test('the processor injects the bound user store through the declared binding', () => {
        const context = new GenericApplicationContext('auth-aware-users');
        context.setValue(USER_STORE, users);
        const service = new (AsUserStoreAware(class {}))() as unknown as { userStore: UserStore | null };
        new ApplicationContextAwareProcessor(context).processBeforeInitialization('service', service);
        expect(service.userStore).toBe(users);
    });
});
