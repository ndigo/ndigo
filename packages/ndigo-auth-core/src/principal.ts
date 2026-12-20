/**
 * Represents an authenticated user or entity in the system.
 *
 * @example
 * ```ts
 * const value = {} as Principal;
 * ```
 */
export interface Principal {
    /** Unique identifier for this principal. */
    readonly id: string;

    /**
     * Human-readable name for display and logs. It is not an identifier:
     * {@link id} is the stable one, and `name` may change or be absent.
     *
     * What it holds depends on the adapter that produced the principal:
     * `CredentialsAuthAdapter` and `JWTAdapter` issuance/refresh use the
     * account's `username`; a validated JWT uses the `name` claim, then
     * `email`, then `'Unknown'`; the OIDC client adapter uses `name`, then
     * `preferred_username`, then `'Unknown'`. `AnonymousPrincipal` uses
     * `'Anonymous'`.
     */
    readonly name: string;

    /** Roles assigned to this principal. */
    readonly roles: ReadonlyArray<string>;

    /** OAuth scopes granted to this principal. */
    readonly scopes: ReadonlyArray<string>;

    /**
     * Returns `true` if this principal has the given role.
     *
     * @param role - The role name to test.
     * @returns Whether the role is assigned.
     */
    hasRole(role: string): boolean;

    /**
     * Returns `true` if this principal has **at least one** of the given roles.
     *
     * @param roles - The role names to test.
     * @returns Whether any role is assigned.
     */
    hasAnyRole(...roles: string[]): boolean;

    /**
     * Returns `true` if this principal has the given scope.
     *
     * @param scope - The scope name to test.
     * @returns Whether the scope is granted.
     */
    hasScope(scope: string): boolean;

    /**
     * Returns `true` if this principal has **at least one** of the given scopes.
     *
     * @param scopes - The scope names to test.
     * @returns Whether any scope is granted.
     */
    hasAnyScope(...scopes: string[]): boolean;
}

/**
 * Sentinel principal representing an unauthenticated user.
 *
 * @example
 * ```ts
 * import { AnonymousPrincipal } from '@ndigo/auth-core';
 *
 * const anonymous = new AnonymousPrincipal();
 *
 * console.log(anonymous.id); // 'anonymous'
 * console.log(anonymous.name); // 'Anonymous'
 * console.log(anonymous.hasRole('admin')); // false
 * ```
 */
export class AnonymousPrincipal implements Principal {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "AnonymousPrincipal".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object AnonymousPrincipal]"
     */
    get [Symbol.toStringTag](): string {
        return 'AnonymousPrincipal';
    }

    /** The sentinel id (`'anonymous'`). */
    readonly id = 'anonymous';
    /** The display name (`'Anonymous'`). */
    readonly name = 'Anonymous';
    /** The empty role set. */
    readonly roles: ReadonlyArray<string> = [];
    /** The empty scope set. */
    readonly scopes: ReadonlyArray<string> = [];

    /**
     * Always `false` for the anonymous sentinel.
     *
     * @param _role - Ignored.
     * @returns Always `false`.
     */
    hasRole(_role: string): boolean {
        return false;
    }

    /**
     * Always `false` for the anonymous sentinel.
     *
     * @param _roles - Ignored.
     * @returns Always `false`.
     */
    hasAnyRole(..._roles: string[]): boolean {
        return false;
    }

    /**
     * Always `false` for the anonymous sentinel.
     *
     * @param _scope - Ignored.
     * @returns Always `false`.
     */
    hasScope(_scope: string): boolean {
        return false;
    }

    /**
     * Always `false` for the anonymous sentinel.
     *
     * @param _scopes - Ignored.
     * @returns Always `false`.
     */
    hasAnyScope(..._scopes: string[]): boolean {
        return false;
    }
}

/**
 * The framework's concrete principal, used by authentication adapters to
 * materialize identities from user records (e.g.
 * `CredentialsAuthAdapter`).
 *
 * @example
 * ```ts
 * import { DefaultPrincipal } from '@ndigo/auth-core';
 *
 * const principal = new DefaultPrincipal('usr_42', 'Ada Lovelace', ['admin'], ['profile:read']);
 *
 * console.log(principal.hasRole('admin')); // true
 * console.log(principal.hasAnyRole('editor', 'admin')); // true
 * console.log(principal.hasScope('profile:write')); // false
 * ```
 */
export class DefaultPrincipal implements Principal {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "DefaultPrincipal".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object DefaultPrincipal]"
     */
    get [Symbol.toStringTag](): string {
        return 'DefaultPrincipal';
    }

    /** Unique identifier for this principal. */
    readonly id: string;
    /** Human-readable name; see {@link Principal.name}. */
    readonly name: string;
    /** Roles assigned to this principal. */
    readonly roles: ReadonlyArray<string>;
    /** OAuth scopes granted to this principal. */
    readonly scopes: ReadonlyArray<string>;
    /** Cached role set for O(1) membership checks. */
    readonly #roleSet: ReadonlySet<string>;
    /** Cached scope set for O(1) membership checks. */
    readonly #scopeSet: ReadonlySet<string>;

    /**
     * Creates a principal.
     *
     * @param id - The stable account identifier.
     * @param name - The display name; see {@link Principal.name} for what each
     *   adapter puts here.
     * @param roles - Assigned roles.
     * @param scopes - Granted OAuth scopes.
     */
    constructor(id: string, name: string, roles: readonly string[] = [], scopes: readonly string[] = []) {
        this.id = id;
        this.name = name;
        this.roles = roles;
        this.scopes = scopes;
        this.#roleSet = new Set(roles);
        this.#scopeSet = new Set(scopes);
    }

    /**
     * Returns `true` if this principal has the given role.
     *
     * @param role - The role name to test.
     * @returns Whether the role is assigned.
     */
    hasRole(role: string): boolean {
        return this.#roleSet.has(role);
    }

    /**
     * Returns `true` if this principal has at least one of the given roles.
     *
     * @param roles - The role names to test.
     * @returns Whether any role is assigned.
     */
    hasAnyRole(...roles: string[]): boolean {
        return roles.some((role) => this.#roleSet.has(role));
    }

    /**
     * Returns `true` if this principal has the given scope.
     *
     * @param scope - The scope name to test.
     * @returns Whether the scope is granted.
     */
    hasScope(scope: string): boolean {
        return this.#scopeSet.has(scope);
    }

    /**
     * Returns `true` if this principal has at least one of the given scopes.
     *
     * @param scopes - The scope names to test.
     * @returns Whether any scope is granted.
     */
    hasAnyScope(...scopes: string[]): boolean {
        return scopes.some((scope) => this.#scopeSet.has(scope));
    }
}

/**
 * Duck-type guard for {@link Principal}: shape check, not identity —
 * per STYLE_GUIDE §3.7, property/method-presence guards use the `like*`
 * prefix (`is*` is reserved for `instanceof`/`typeof` checks).
 *
 * @param value - The candidate value to inspect.
 * @returns `true` when the value has the principal shape.
 *
 * @example
 * ```ts
 * likePrincipal();
 * ```
 */
export function likePrincipal(value: unknown): value is Principal {
    return (
        typeof value === 'object' &&
        value !== null &&
        typeof (value as Principal).id === 'string' &&
        typeof (value as Principal).name === 'string' &&
        Array.isArray((value as Principal).roles) &&
        Array.isArray((value as Principal).scopes)
    );
}
