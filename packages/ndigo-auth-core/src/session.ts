/**
 * The auth-session contract and default implementation.
 */
import { type Principal } from './principal';

/**
 * Represents an authenticated user session.
 *
 * Sessions are managed by the framework and provide access to the current
 * principal, authentication token, and session lifecycle methods.
 *
 * @example
 * ```ts
 * const value = {} as AuthSession;
 * ```
 */
export interface AuthSession {
    /** The authenticated principal, or `null`. */
    readonly principal: Principal | null;
    /** The session/access token, or `null`. */
    readonly token: string | null;
    /** Whether both a principal and token are set. */
    readonly isAuthenticated: boolean;

    /**
     * Sets the principal and token, marking the session as authenticated.
     *
     * @param principal - The authenticated principal.
     * @param token - The session or access token.
     */
    setPrincipal(principal: Principal, token: string): void;

    /**
     * Clears the session, resetting to an unauthenticated state.
     */
    clear(): void;
}

/**
 * Default implementation of {@link AuthSession}.
 *
 * Stores the principal and token in private fields. Starts in an
 * unauthenticated state with no principal or token.
 *
 * @example
 * ```ts
 * import { DefaultAuthSession, DefaultPrincipal } from '@ndigo/auth-core';
 *
 * const session = new DefaultAuthSession();
 *
 * console.log(session.isAuthenticated); // false
 * session.setPrincipal(new DefaultPrincipal('usr_42', 'Ada Lovelace', ['admin']), 'tok_abc123');
 * console.log(session.isAuthenticated); // true
 * console.log(session.principal?.name); // 'Ada Lovelace'
 * ```
 */
export class DefaultAuthSession implements AuthSession {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "DefaultAuthSession".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object DefaultAuthSession]"
     */
    get [Symbol.toStringTag](): string {
        return 'DefaultAuthSession';
    }

    #principal: Principal | null = null;
    #token: string | null = null;

    /**
     * The authenticated principal, or `null`.
     */
    get principal(): Principal | null {
        return this.#principal;
    }

    /**
     * The session/access token, or `null`.
     */
    get token(): string | null {
        return this.#token;
    }

    /**
     * Whether both a principal and token are set.
     */
    get isAuthenticated(): boolean {
        return this.#principal !== null && this.#token !== null;
    }

    /**
     * Sets the principal and token, marking the session authenticated.
     *
     * @param principal - The authenticated principal.
     * @param token - The session or access token.
     */
    setPrincipal(principal: Principal, token: string): void {
        this.#principal = principal;
        this.#token = token;
    }

    /**
     * Clears the session.
     */
    clear(): void {
        this.#principal = null;
        this.#token = null;
    }
}
