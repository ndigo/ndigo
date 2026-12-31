/**
 * Shipped bearer-token guard for the management surface: a timing-safe,
 * fail-closed `RouteHandlerInterceptor` for an unconditional access guard.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { AuthorizationHeader } from '@ndigo/http';
import { denialOf, type InterceptorDenial, type ModelAndView, type RouteHandlerInterceptor } from '@ndigo/dispatcher';
import { getNodeRequest } from '@ndigo/platform-node';
import type { Route } from '@ndigo/router';

/** Reused parser for the standard `Authorization: Bearer <token>` header. */
const AUTHORIZATION_HEADER = new AuthorizationHeader('Authorization');

/**
 * Options for {@link BearerTokenGuard}.
 *
 * @example
 * ```ts
 * const init: BearerTokenGuardInit = { token: process.env.NDIGO_MANAGEMENT_TOKEN ?? '' };
 * ```
 */
export interface BearerTokenGuardInit {
    /**
     * Accepted bearer token, or multiple tokens during rotation. Required and
     * non-empty; the constructor throws on an empty/missing token so a
     * misconfigured guard fails closed at startup rather than running open.
     */
    readonly token: string | readonly string[];
    /**
     * Extracts the raw `Authorization` header value from the route. Defaults
     * to the Node request headers (`getNodeRequest(route)?.headers['authorization']`);
     * override for non-HTTP route or test seams.
     */
    readonly extractAuthorization?: (route: Route) => string | null | undefined;
    /**
     * JSON-safe body fields for a 401 denial (default `{ error: 'Unauthorized' }`).
     * Returned through `denialOf(401, { body })`; the platform finalizer folds
     * them into the 401 problem document (its canonical `type`/`title`/`status`
     * stay framework-owned).
     */
    readonly unauthorizedBody?: Record<string, unknown>;
}

/**
 * Unconditional bearer-token guard for management endpoints (or any route it
 * is scoped to). Accepts `Authorization: Bearer <token>` matching one of the
 * configured tokens, comparing SHA-256 digests with `timingSafeEqual` (so
 * token length is not observable and every candidate is checked). Missing,
 * malformed, or wrong tokens — and extraction errors — fail closed with a
 * `401` {@link InterceptorDenial}. It never reads handler metadata, unlike the
 * metadata-driven `AuthRouteGuard`, which is why it is the recommended guard
 * for management handlers (they carry no `@authenticated` metadata).
 *
 * Scope it with `ManagementAutoConfiguration({ accessGuard })` (plus
 * `accessGuardExclude` to leave e.g. `/health` open) or attach it to your own
 * mapping with `attachManagementGuard`.
 *
 * @example
 * ```ts
 * import { BearerTokenGuard } from '@ndigo/management';
 * import type { Route } from '@ndigo/router';
 *
 * declare const route: Route;
 * const guard = new BearerTokenGuard({ token: process.env.NDIGO_MANAGEMENT_TOKEN ?? '' });
 * const denial = await guard.preHandle(route);
 * // { statusCode: 401, body: { error: 'Unauthorized' } } when the token is absent/wrong
 * ```
 */
export class BearerTokenGuard implements RouteHandlerInterceptor {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "BearerTokenGuard".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object BearerTokenGuard]"
     */
    get [Symbol.toStringTag](): string {
        return 'BearerTokenGuard';
    }

    readonly #digests: readonly Buffer[];
    readonly #extractAuthorization: (route: Route) => string | null | undefined;
    readonly #unauthorizedBody: Record<string, unknown>;

    /**
     * @param init - Accepted token(s), optional header extractor, and denial body.
     * @throws `TypeError` when options or token(s) are missing/empty.
     */
    constructor(init: BearerTokenGuardInit) {
        if (init === null || typeof init !== 'object') {
            throw new TypeError('BearerTokenGuard: options are required');
        }
        const raw: unknown = typeof init.token === 'string' ? [init.token] : init.token;
        if (
            !Array.isArray(raw) ||
            raw.length === 0 ||
            raw.some((value) => typeof value !== 'string' || value.length === 0)
        ) {
            throw new TypeError(
                'BearerTokenGuard: token must be a non-empty string or a non-empty array of non-empty strings'
            );
        }
        this.#digests = Object.freeze(
            (raw as readonly string[]).map((token) => createHash('sha256').update(token, 'utf8').digest())
        );
        this.#extractAuthorization = init.extractAuthorization ?? defaultAuthorization;
        this.#unauthorizedBody = init.unauthorizedBody ?? { error: 'Unauthorized' };
    }

    /**
     * Allows the request when its bearer token matches a configured token;
     * otherwise returns a `401` denial.
     *
     * @param route - The route being dispatched.
     * @param _handler - The resolved handler, when known (unused).
     * @returns `true` when authenticated, or a `401` {@link InterceptorDenial}.
     */
    async preHandle(route: Route, _handler?: object): Promise<boolean | InterceptorDenial> {
        let authorization: string | null | undefined;
        try {
            authorization = this.#extractAuthorization(route);
        } catch {
            return this.#denial();
        }
        const token = AUTHORIZATION_HEADER.bearerToken(authorization);
        if (token === undefined || token.length === 0) {
            return this.#denial();
        }
        const digest = createHash('sha256').update(token, 'utf8').digest();
        let matched = false;
        for (const expected of this.#digests) {
            // Check every candidate (no short-circuit) in constant time per pair.
            matched = timingSafeEqual(digest, expected) || matched;
        }
        return matched ? true : this.#denial();
    }

    /**
     * No-op post-handle hook.
     *
     * @param _route - The dispatched route.
     * @param _handler - The handler that ran.
     * @param _modelAndView - The produced model and view.
     * @returns A promise that resolves immediately.
     */
    async postHandle(_route: Route, _handler: object | undefined, _modelAndView: ModelAndView): Promise<void> {
        // no-op
    }

    /**
     * No-op completion hook.
     *
     * @param _route - The completed route.
     * @param _handler - The handler instance, when known.
     * @param _error - The request error, if any.
     * @returns A promise that resolves immediately.
     */
    async completeHandle(_route: Route, _handler: object | undefined, _error: Error): Promise<void> {
        // no-op
    }

    #denial(): InterceptorDenial {
        return denialOf(401, { body: this.#unauthorizedBody });
    }
}

/**
 * Reads the Authorization header from the Node request bound to the route.
 *
 * @param route - The route being dispatched.
 * @returns The raw header value, or `undefined` when absent.
 */
function defaultAuthorization(route: Route): string | null | undefined {
    const value = getNodeRequest(route)?.headers['authorization'];
    return Array.isArray(value) ? value[0] : value;
}
