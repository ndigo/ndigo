/**
 * OpenAPI docs auto-configuration for Node applications.
 *
 * Registers:
 * - `GET {path}` — the OpenAPI 3.0.3 spec document, derived at runtime from
 *   the dispatcher's route tables (never from source comments).
 * - `GET {uiPath}` — Swagger UI (assets served from `swagger-ui-dist`, no
 *   CDN), wired to the spec URL.
 *
 * Register alongside `NodeAutoConfiguration`:
 *
 * ```ts
 * const app = new ApplicationBuilder([
 *     NodeAutoConfiguration,
 *     ManagementAutoConfiguration,
 *     OpenAPIDocsAutoConfiguration,
 *     AppConfiguration,
 * ]);
 * ```
 *
 * The endpoints are **open by default** (the `ManagementAutoConfiguration`
 * posture); on an untrusted network pass a guard
 * (`OpenAPIDocsAutoConfiguration({ accessGuard })`) scoped to the docs
 * paths, and/or firewall the routes at the network boundary.
 */
import '@tsmetadata/polyfill';
import { configuration, entry } from '@ndigo/context';
import {
    AccessControlCondition,
    HTTPMethodCondition,
    MatrixParamCondition,
    QueryParamCondition,
    PatternsRouteCondition,
    RadixMetadataHandlerMapping,
    RouteMappingInfo,
    type RouteHandlerInterceptor,
} from '@ndigo/dispatcher';
import { type OpenAPIGeneratorOptions } from '@ndigo/openapi';
import type { Route } from '@ndigo/router';
import { OpenAPIDocsController } from './openapi-docs-controller';
import { SwaggerUIController } from './swagger-ui-controller';
import { SecurityHeadersRouteHandlerInterceptor } from './security-headers-interceptor';

/**
 * Options for {@link OpenAPIDocsAutoConfiguration}.
 *
 * @example
 * ```ts
 * const value = {} as OpenAPIDocsAutoConfigurationInit;
 * ```
 */
export interface OpenAPIDocsAutoConfigurationInit extends OpenAPIGeneratorOptions {
    /** Kill switch for serving (generation stays usable via the library). */
    enabled?: boolean;
    /** Spec document URL; defaults to `/v3/api-docs`. */
    path?: string;
    /** Swagger UI URL; defaults to `/swagger-ui/`. */
    uiPath?: string;
    /**
     * Interceptor applying only to the docs endpoints (spec, UI page and
     * assets) — the `ManagementAutoConfiguration` guard pattern.
     *
     * The docs controllers carry no `@authenticated`/`@authorized` metadata,
     * so a metadata-driven guard (e.g. the auth-server's `AuthRouteGuard`,
     * which derives every requirement from handler metadata) would always
     * permit these endpoints. Use an **unconditional** guard that checks the
     * request itself — a token-presence or token-adapter guard.
     */
    accessGuard?: RouteHandlerInterceptor;
}

/**
 * Resolved docs options (defaults applied). `uiPath` is normalized to a
 * trailing-slash form so `{uiPath}{*file}` concatenation is clean.
 *
 * @example
 * ```ts
 * const value = {} as ResolvedOpenAPIDocsInit;
 * ```
 */
export interface ResolvedOpenAPIDocsInit extends OpenAPIGeneratorOptions {
    /** Whether the docs endpoints are enabled. */
    enabled: boolean;
    /** The spec path. */
    path: string;
    /** The Swagger UI path. */
    uiPath: string;
    /** Optional access guard for both endpoints. */
    accessGuard: RouteHandlerInterceptor | undefined;
}

/**
 * Builds resolved options from caller options, applying defaults and the
 * UI-path normalization.
 *
 * @param options - The caller options.
 * @returns The resolved options.
 *
 * @example
 * ```ts
 * resolveOpenAPIDocsOptions();
 * ```
 */
export function resolveOpenAPIDocsOptions(options: OpenAPIDocsAutoConfigurationInit): ResolvedOpenAPIDocsInit {
    const uiRaw = options.uiPath ?? '/swagger-ui/';
    return {
        enabled: options.enabled ?? true,
        path: options.path ?? '/v3/api-docs',
        uiPath: uiRaw.endsWith('/') ? uiRaw : `${uiRaw}/`,
        accessGuard: options.accessGuard,
        title: options.title,
        version: options.version,
        description: options.description,
        servers: options.servers,
        securitySchemes: options.securitySchemes,
        security: options.security,
        excludePaths: options.excludePaths,
        include: options.include,
    };
}

/**
 * Handler mapping for the docs endpoints. Routes are registered explicitly at
 * construction, so `init()` must not discover application handlers from the
 * context: the base mapping's scan registers every `@routeMapping` controller
 * on this mapping too, which would let it claim non-docs routes with only the
 * docs interceptor chain — shadowing the platform mapping and dropping its
 * session, auth, feature-gate, rate-limit and CORS interceptors (#1088).
 */
class DocsHandlerMapping extends RadixMetadataHandlerMapping {
    override init(): void {
        // Explicit routes only; see the class doc comment.
    }
}

/**
 * Scopes a guard to the docs endpoints so it never denies (or rewrites)
 * non-docs routes.
 */
function scopedToDocsPaths(guard: RouteHandlerInterceptor, options: ResolvedOpenAPIDocsInit): RouteHandlerInterceptor {
    const prefixes = [options.path, options.uiPath].map((candidate) =>
        candidate.endsWith('/') ? candidate : `${candidate}/`
    );
    const isDocsPath = (route: Route) =>
        prefixes.some((prefix) => route.path === prefix.slice(0, -1) || route.path.startsWith(prefix));
    return {
        async preHandle(route, handler) {
            if (!isDocsPath(route)) return true;
            return guard.preHandle(route, handler);
        },
        async postHandle(route, handler, modelAndView) {
            if (!isDocsPath(route)) return;
            await guard.postHandle?.(route, handler, modelAndView);
        },
        async completeHandle(route, handler, error) {
            if (!isDocsPath(route)) return;
            await guard.completeHandle?.(route, handler, error);
        },
        async transformResult(route, handler, result) {
            if (!isDocsPath(route)) return undefined;
            return guard.transformResult?.(route, handler, result);
        },
    };
}

/**
 * Auto-configuration serving the generated OpenAPI spec + Swagger UI.
 *
 * The docs endpoints are registered **at construction** (per-instance
 * paths — decorators cannot carry instance options), carrying a private
 * access condition so the spec never self-references (dispatch never reads
 * the access condition).
 *
 * @example
 * ```ts
 * import { OpenAPIDocsAutoConfiguration, OpenAPIDocsController } from '@ndigo/platform-node';
 *
 * const configuration = new OpenAPIDocsAutoConfiguration({ path: '/docs', title: 'Example API' });
 * const controller = configuration.docsController();
 *
 * console.log(controller instanceof OpenAPIDocsController); // true
 * console.log(configuration.handlerMappings().length); // 1
 * ```
 */
@configuration
export class OpenAPIDocsAutoConfiguration {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "OpenAPIDocsAutoConfiguration".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object OpenAPIDocsAutoConfiguration]"
     */
    get [Symbol.toStringTag](): string {
        return 'OpenAPIDocsAutoConfiguration';
    }

    readonly #config: ResolvedOpenAPIDocsInit;
    readonly #docs: OpenAPIDocsController;
    readonly #ui: SwaggerUIController;

    constructor(init: OpenAPIDocsAutoConfigurationInit = {}) {
        this.#config = resolveOpenAPIDocsOptions(init);
        // Single instances: the entries (context-aware injection) and
        // the mapping registration must address the same controllers.
        this.#docs = new OpenAPIDocsController(this.#config);
        this.#ui = new SwaggerUIController(this.#config);
    }

    /**
     * The spec controller entry (context-aware: reads the dispatcher at
     * request time; generation is lazy + memoized).
     *
     * @returns The docs controller.
     */
    @entry()
    docsController(): OpenAPIDocsController {
        return this.#docs;
    }

    /**
     * The Swagger UI controller entry (page + assets).
     *
     * @returns The UI controller.
     */
    @entry()
    swaggerUIController(): SwaggerUIController {
        return this.#ui;
    }

    /**
     * The mapping serving the spec and UI, with the configured guard.
     *
     * Declared as the `handlerMappings` collection entry (the resolution
     * the strategy checks first), immune to registration-order clobbering.
     * Only the explicitly registered docs routes live here; application
     * routes stay on the platform mapping so its interceptor chain (auth
     * guards, session restore, rate limiting, CORS) is never bypassed.
     *
     * @returns The docs mapping.
     */
    @entry()
    handlerMappings(): RadixMetadataHandlerMapping[] {
        if (!this.#config.enabled) return [];
        const mapping = new DocsHandlerMapping();
        // The default-on security-header set for every Node response
        // (same instance shape as the main mapping in NodeAutoConfiguration) —
        // /v3/api-docs, the UI page and its assets otherwise bypass the
        // interceptor attached to the *platform* mapping.
        mapping.interceptors.unshift(new SecurityHeadersRouteHandlerInterceptor());
        if (this.#config.accessGuard) {
            mapping.interceptors.push(scopedToDocsPaths(this.#config.accessGuard, this.#config));
        }
        const { path, uiPath } = this.#config;

        // Runtime registration: decorator routes cannot carry instance
        // options, and `private` access excludes these endpoints from the
        // generated spec (dispatch never reads the access condition).
        this.#register(mapping, this.#docs, 'spec', `${path}/`);
        this.#register(mapping, this.#ui, 'page', `${uiPath}`);
        this.#register(mapping, this.#ui, 'asset', `${uiPath}{*file}`);
        return [mapping];
    }

    #register(mapping: RadixMetadataHandlerMapping, handler: object, method: string, pattern: string): void {
        mapping.registerMapping(
            new RouteMappingInfo(
                `ndigo-openapi:${method}`,
                new PatternsRouteCondition(new Set([pattern])),
                new QueryParamCondition(),
                new MatrixParamCondition(),
                null,
                new AccessControlCondition('private'),
                new HTTPMethodCondition('GET')
            ),
            handler,
            method
        );
    }
}
