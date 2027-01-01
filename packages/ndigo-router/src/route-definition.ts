/**
 * A type-safe route definition that can generate URLs, navigate, parse, and match routes.
 */
import { type Route } from './route';
import { PathRoute } from './path-route';
import { type Registry } from '@ndigo/factory';
import { ROUTER } from './context-tokens';
import type { Router } from './router';
import { type CachePolicy, IllegalStateError, type Matchable } from '@ndigo/core';
import type { HTTPMethod } from '@ndigo/http';

/**
 * Mapping metadata carried alongside a route definition by `RouteRegistry`.
 *
 * Condition expressions use the canonical route-mapping syntax (`filter=active`,
 * `!view`, `color=red`); every entry is optional because most routes are
 * unconditioned.
 *
 * @example
 * ```ts
 * const metadata: RouteDefinitionMetadata = { method: 'GET', queryParams: ['view=compact'] };
 * ```
 */
export interface RouteDefinitionMetadata {
    /** The HTTP method fixed by the mapping, when declared. */
    readonly method?: HTTPMethod;
    /** Query-parameter condition expressions (canonical strings). */
    readonly queryParams?: readonly string[];
    /** Matrix-parameter condition expressions (canonical strings). */
    readonly matrixParams?: readonly string[];
    /** Declarative cache policy from the handler's `@apiDocs({ cachePolicy })`, when declared. */
    readonly cachePolicy?: CachePolicy;
}

// ── Type helpers ────────────────────────────────────────────────────────────

/**
 * The parameter object a route pattern requires, derived from its `{name}`
 * placeholders: each placeholder becomes a required `string` field, and a
 * pattern without placeholders needs no arguments.
 *
 * @example
 * ```ts
 * type _Alias = RouteParams;
 * ```
 */
export type RouteParams<T extends string> = T extends `${string}{${infer P}}${infer Rest}`
    ? Record<P, string> & RouteParams<Rest>
    : {};

// ── RouteDefinition ─────────────────────────────────────────────────────────

/**
 * A route pattern bound to its registry: `url()` interpolates parameters into
 * an absolute path, `href()` into a fragment link, and both reject a missing or
 * unknown parameter instead of emitting a broken URL.
 *
 * @example
 * ```ts
 * import { RouteDefinition } from '@ndigo/router';
 * import { DefaultFactory } from '@ndigo/factory';
 *
 * const definition = new RouteDefinition('/users/{id}', new DefaultFactory());
 *
 * console.log(definition.url({ id: '42' })); // '/users/42'
 * console.log(definition.href({ id: '42' })); // '#/users/42'
 * console.log(definition.matches('/users/42')); // true
 * ```
 */
export class RouteDefinition<TPattern extends string = string> implements Matchable<string> {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "RouteDefinition".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object RouteDefinition]"
     */
    get [Symbol.toStringTag](): string {
        return 'RouteDefinition';
    }

    /** The route pattern this definition is bound to. */
    readonly pattern: TPattern;
    /** Mapping conditions/method metadata, when declared on the route mapping. */
    readonly mapping: RouteDefinitionMetadata | undefined;
    readonly #context: Registry;

    constructor(pattern: TPattern, context: Registry, mapping?: RouteDefinitionMetadata) {
        this.pattern = pattern;
        this.mapping = mapping;
        this.#context = context;
    }

    /**
     * Interpolates parameters into an absolute path.
     *
     * @param params - The path parameters.
     * @returns The absolute path.
     */
    url(params: RouteParams<TPattern>): string {
        return this.#interpolate(params);
    }

    /**
     * Interpolates parameters into a fragment link.
     *
     * @param params - The path parameters.
     * @returns The fragment href.
     */
    href(params?: RouteParams<TPattern>): string {
        return `#${this.#interpolate(params ?? ({} as RouteParams<TPattern>))}`;
    }

    /**
     * Navigates the registered router to the interpolated path.
     *
     * @param params - The path parameters.
     * @returns Nothing; navigation is fire-and-forget.
     */
    navigate(params: RouteParams<TPattern>): void {
        const router = this.#context.getValue<Router | undefined>(ROUTER) as Router | undefined;
        if (!router) {
            throw new IllegalStateError(
                `RouteRegistry: Cannot navigate to "${this.pattern}" — no Router registered in the application context.`
            );
        }
        const path = this.#interpolate(params);
        if (router.navigate) {
            void router.navigate(path);
        }
    }

    /**
     * Parses a path against this definition.
     *
     * @param path - The path to parse.
     * @returns The bound route, or `null` when it does not match.
     */
    parse(path: string): Route<RouteParams<TPattern>> | null {
        const route = new PathRoute(path);

        // `resolveParams` performs the match and binds the extracted parameters
        // onto the route (`:id` and `{id}` syntaxes) — without it, a parsed
        // route carried `params: null`.
        if (route.resolveParams(this.pattern) === null) {
            return null;
        }

        return route as Route<RouteParams<TPattern>>;
    }

    /**
     * Whether a path matches this definition.
     *
     * @param path - The path to test.
     * @returns Whether the path matches.
     */
    matches(path: string): boolean {
        return this.parse(path) !== null;
    }

    /**
     * Replaces `{name}` and `:name` placeholders with encoded parameter values.
     *
     * Rejects a missing parameter (a placeholder with no value) and an unknown
     * one (a value no placeholder consumed), as the class contract promises.
     *
     * @param params - The path parameters.
     * @returns The interpolated path.
     */
    #interpolate(params: RouteParams<TPattern>): string {
        const values = (params ?? {}) as Record<string, unknown>,
            used = new Set<string>();
        const url = this.pattern.replace(
            /\{([^}]+)\}|:([A-Za-z0-9_]+)/gu,
            (_match: string, braced?: string, colon?: string) => {
                const raw = braced ?? colon ?? '';
                // `{*rest}` binds `rest`; `{id:pattern}` binds `id`.
                const key = raw.startsWith('*') ? raw.slice(1) : raw.split(':')[0];
                const value = values[key];
                if (value === undefined || value === null) {
                    throw new IllegalStateError(`Route '${this.pattern}' is missing parameter '${key}'`);
                }
                used.add(key);
                // A greedy segment keeps its slashes; every other value is one segment.
                return raw.startsWith('*')
                    ? String(value).split('/').map(encodeURIComponent).join('/')
                    : encodeURIComponent(String(value));
            }
        );
        const unknown = Object.keys(values).filter((key) => !used.has(key));
        if (unknown.length > 0) {
            throw new IllegalStateError(`Route '${this.pattern}' has no parameter(s) ${unknown.join(', ')}`);
        }
        return url;
    }
}
