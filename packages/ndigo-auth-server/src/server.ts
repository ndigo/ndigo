/**
 * Server-side authentication coordinator.
 */
import { type AuthAdapter, type Principal } from '@ndigo/auth-core';
import { AuthRegistry } from '@ndigo/auth-core';
import { IllegalStateError } from '@ndigo/core';

/**
 * Server-side authentication coordinator.
 *
 * Responsible for validating incoming requests using the configured
 * authentication adapters and resolving the associated principal.
 *
 * @example
 * ```ts
 * import { AuthServer } from '@ndigo/auth-server';
 * import { DefaultPrincipal } from '@ndigo/auth-core';
 *
 * const server = new AuthServer().register({
 *     id: 'demo',
 *     validate: async (token) => (token === 'tok_abc123' ? new DefaultPrincipal('usr_42', 'Ada Lovelace') : null),
 *     authenticate: async () => ({ principal: null, token: null, expiresAt: null }),
 *     refresh: async () => ({ principal: null, token: null, expiresAt: null }),
 *     logout: async () => {},
 * });
 *
 * console.log((await server.validate('demo', 'tok_abc123'))?.id); // 'usr_42'
 * console.log(await server.validate('demo', 'expired')); // null
 * ```
 */
export class AuthServer {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "AuthServer".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object AuthServer]"
     */
    get [Symbol.toStringTag](): string {
        return 'AuthServer';
    }

    /** Adapters registered on this server, shadowing the global registry. */
    readonly #adapters = new Map<string, AuthAdapter>();

    /**
     * Registers an adapter scoped to this server instance.
     *
     * Instance-scoped registrations shadow the process-wide
     * `AuthRegistry` for the same id without mutating it, so two
     * application contexts in one process cannot collide on `'jwt'` or
     * `'oidc'`.
     *
     * @param adapter - The adapter to register.
     * @returns This server.
     */
    register(adapter: AuthAdapter): this {
        this.#adapters.set(adapter.id, adapter);
        return this;
    }

    /** Resolves an adapter, preferring the instance-scoped registration. */
    #getAdapter(id: string): AuthAdapter | undefined {
        return this.#adapters.get(id) ?? AuthRegistry.getAdapter(id);
    }

    /**
     * Validates a token using the appropriate adapter.
     *
     * @param adapterId - The ID of the adapter to use for validation.
     * @param token - The token to validate.
     * @returns The authenticated {@link Principal}, or `null` if validation fails.
     */
    async validate(adapterId: string, token: string): Promise<Principal | null> {
        const adapter = this.#getAdapter(adapterId);
        if (!adapter) {
            throw new IllegalStateError(`Authentication adapter '${adapterId}' not found`);
        }
        return adapter.validate(token);
    }

    /**
     * Validates a token against an explicit list of adapter IDs, returning
     * the first principal that verifies it.
     *
     * The adapter list is explicit and fail-closed: an unregistered adapter
     * ID throws rather than being silently skipped, so a token can never be
     * accepted by a scheme that was not deliberately selected. This matches
     * the documented security model — `AuthRouteGuard` validates against
     * exactly the adapters it was configured with; validating against *every*
     * registered adapter is not supported.
     *
     * @param token - The token to validate.
     * @param adapterIds - The adapters to try, in fallback order. An unknown
     *   ID throws.
     * @returns The authenticated {@link Principal}, or `null` if no listed
     *   adapter could validate the token.
     */
    async validateAny(token: string, adapterIds: string[]): Promise<Principal | null> {
        for (const adapterId of adapterIds) {
            const adapter = this.#getAdapter(adapterId);
            if (!adapter) {
                throw new IllegalStateError(`Authentication adapter '${adapterId}' not found`);
            }
            try {
                // oxlint-disable-next-line no-await-in-loop -- adapters form an ordered fallback chain; the first successful validation wins, so later adapters must not run early or in parallel.
                const principal = await adapter.validate(token);
                if (principal) return principal;
            } catch {
                // Continue to next adapter
            }
        }
        return null;
    }
}
