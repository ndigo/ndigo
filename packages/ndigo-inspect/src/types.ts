/**
 *
 * Public types for the `@ndigo/inspect` manifest.
 */

import type { ApplicationContext } from '@ndigo/context';
import type { CachePolicy } from '@ndigo/core';
import type { MappingEntry, RouteHandlerMethod, RouteMappingInfo } from '@ndigo/dispatcher';
import type { RouteDefinition, RouteRegistry } from '@ndigo/router';

/**
 * The manifest schema version. Bumped when the emitted shape changes
 * incompatibly; consumers switch on it.
 *
 * @example
 * ```ts
 * type _Alias = InspectManifestVersion;
 * ```
 */
export type InspectManifestVersion = 1;

/**
 * The application identity block: the context name (when it has one) and the
 * active profile set.
 *
 * @example
 * ```ts
 * const value = {} as InspectApp;
 * ```
 */
export interface InspectApp {
    /** The application context's name. */
    name?: string;
    /** The active profiles at inspection time (empty when none are set). */
    profiles: string[];
}

/**
 * A declarative route definition as emitted by the manifest.
 *
 * @example
 * ```ts
 * const value = {} as InspectRoute;
 * ```
 */
export interface InspectRoute {
    /** The route's stable key (the `RouteRegistry` dotted key, or the pattern). */
    name: string;
    /** The route pattern (e.g. `/users/{id}`). */
    path: string;
    /** The fixed HTTP method, when the route is a conditioned variant. */
    method?: string;
    /** Query-parameter condition expressions, when declared on the mapping. */
    queryParams?: string[];
    /** Matrix-parameter condition expressions, when declared on the mapping. */
    matrixParams?: string[];
    /** Declarative cache policy from the handler's `@apiDocs({ cachePolicy })`, when declared. */
    cachePolicy?: CachePolicy;
}

/**
 * The handler a mapping dispatches to.
 *
 * @example
 * ```ts
 * const value = {} as InspectHandler;
 * ```
 */
export interface InspectHandler {
    /** The handler class name. */
    class: string;
    /** The handler method name. */
    method: string;
}

/**
 * A handler method parameter and the source it binds from.
 *
 * @example
 * ```ts
 * const value = {} as InspectParameter;
 * ```
 */
export interface InspectParameter {
    /** The parameter's declared name (e.g. the extractor name). */
    name: string;
    /** The binding source type (e.g. `query:value`, `path:variable`). */
    source: string;
}

/**
 * A registered handler mapping: the pattern it claims, the HTTP methods it
 * accepts, and the handler method it resolves to. Values are never emitted.
 *
 * @example
 * ```ts
 * const value = {} as InspectMapping;
 * ```
 */
export interface InspectMapping {
    /** The route pattern the mapping claims. */
    pattern: string;
    /** The explicit mapping name from `@routeMapping({ name })`, when declared. */
    name?: string;
    /** The accepted HTTP methods; omitted when the mapping matches any method. */
    httpMethods?: string[];
    /** Query-parameter condition expressions (`name`, `name=value`, `!name`, `name!=value`); omitted when unconstrained. */
    queryParams?: string[];
    /** Matrix-parameter condition expressions; omitted when unconstrained. */
    matrixParams?: string[];
    /** `true` when the mapping is a WebSocket endpoint. */
    socket?: boolean;
    /** The MCP tool name, when the handler declares `@toolMapping`. */
    tool?: string;
    /** `true` when the tool is read-only (`@toolMapping({ readOnly: true })`); omitted otherwise (only present with `tool`). */
    toolReadOnly?: boolean;
    /** The `ui://` resource URI linked by `@toolMapping({ ui })`, when declared (only present with `tool`). */
    toolUi?: string;
    /** The resolved handler class + method. */
    handler: InspectHandler;
    /** The handler method's parameters and their binding sources, when declared. */
    parameters?: InspectParameter[];
    /** Declarative cache policy from `@apiDocs({ cachePolicy })`, when declared. */
    cachePolicy?: CachePolicy;
}

/**
 * A configuration key a `@configurationProperties` class declares.
 *
 * Deliberately value-free: only whether the environment currently supplies a
 * value is exposed, never the value itself.
 *
 * @example
 * ```ts
 * const value = {} as InspectConfigEntry;
 * ```
 */
export interface InspectConfigEntry {
    /** The full environment keypath (e.g. `server.port`). */
    key: string;
    /** The declared conversion target (`number`/`boolean`/`date`/`string`), when known. */
    type?: string;
    /** The winning property source name, when the environment can report one. */
    origin?: string;
    /** Whether the environment currently has a value for the key. */
    hasValue: boolean;
}

/**
 * One registered job handler as the manifest reports it: the job type and the
 * handler that serves it, never the handler function itself.
 *
 * @example
 * ```ts
 * const value = {} as InspectJob;
 * ```
 */
export interface InspectJob {
    /** The job type served. */
    type: string;
    /** `<entryName>.<methodName>` — diagnostics and spans. */
    name: string;
    /** Attempts allowed before terminal failure, when declared. */
    maxAttempts?: number;
    /** Per-execution timeout, when declared. */
    timeoutMs?: number;
}

/**
 * The shape a job-handler registry contributes: the registered handlers, in
 * registration order. Structural by design — `@ndigo/inspect` takes no
 * dependency on the jobs package, and the `run` function is ignored.
 *
 * @example
 * ```ts
 * const value = {} as InspectJobHandlerLike;
 * ```
 */
export interface InspectJobHandlerLike {
    /** The job type served. */
    readonly type: string;
    /** `<entryName>.<methodName>` — diagnostics and spans. */
    readonly name: string;
    /** Attempts allowed before terminal failure, when declared. */
    readonly maxAttempts?: number;
    /** Per-execution timeout, when declared. */
    readonly timeoutMs?: number;
    /**
     * The handler function the real registry carries; the manifest ignores it
     * (declared so a registry's rows can be passed through structurally).
     */
    readonly run?: unknown;
}

/**
 * A job-handler source for the manifest: the application's registry (its
 * `handlers` read model) or any structural equivalent.
 *
 * @example
 * ```ts
 * const value = {} as InspectJobSource;
 * ```
 */
export interface InspectJobSource {
    /** The registered handlers, in registration order. */
    readonly handlers: readonly InspectJobHandlerLike[];
}

/**
 * One management endpoint's effective exposure state.
 *
 * @example
 * ```ts
 * const value: InspectManagementEndpoint = { id: 'health', path: '/health', exposed: true };
 * ```
 */
export interface InspectManagementEndpoint {
    /** The endpoint id (`health`, `metrics`, `info`, `loggers`, `env`, `configprops`). */
    id: string;
    /** The endpoint's root path (`/health`, `/info`, …). */
    path: string;
    /** Whether the endpoint is served; disabled endpoints answer `404` per request. */
    exposed: boolean;
}

/**
 * The management surface's effective exposure state. Present only when the
 * context publishes a management exposure source (`ManagementAutoConfiguration`
 * is registered). Disabled endpoints' routes remain listed in `routes` because
 * they stay registered and are gated per request — `exposed` says whether the
 * endpoint actually serves.
 *
 * @example
 * ```ts
 * const value: InspectManagement = {
 *     endpoints: [{ id: 'health', path: '/health', exposed: true }],
 * };
 * ```
 */
export interface InspectManagement {
    /** Every management endpoint, sorted by id then path. */
    endpoints: InspectManagementEndpoint[];
}

/**
 * The deterministic, versioned application manifest.
 *
 * @example
 * ```ts
 * const value = {} as InspectManifest;
 * ```
 */
export interface InspectManifest {
    /** The manifest schema version. */
    version: InspectManifestVersion;
    /** When the manifest was generated (ISO 8601). */
    generatedAt: string;
    /** The application identity block. */
    app: InspectApp;
    /** Declarative routes, sorted by name then path. */
    routes: InspectRoute[];
    /** Registered handler mappings, sorted by pattern then handler. */
    mappings: InspectMapping[];
    /** Declared configuration keys, sorted by key. */
    config: InspectConfigEntry[];
    /** Registered job handlers, sorted by type; the handler function is never carried. */
    jobs: InspectJob[];
    /**
     * Management endpoint exposure, sorted by id then path; omitted when no
     * management exposure source is published on the context.
     */
    management?: InspectManagement;
}

/**
 * A handler-mapping read model: the enumeration seam an
 * `AbstractHandlerMethodMapping` exposes. A structural subset, so callers may
 * pass any mapping that provides either accessor.
 *
 * @example
 * ```ts
 * const value = {} as InspectMappingTable;
 * ```
 */
export interface InspectMappingTable {
    /** Enumerate registered mapping entries, when the mapping supports it. */
    getMappingEntries?(): readonly MappingEntry<RouteMappingInfo>[];
    /** Enumerate mapping → handler-method pairs, when the mapping supports it. */
    getHandlerMethods?(): ReadonlyMap<RouteMappingInfo, RouteHandlerMethod>;
}

/**
 * A dispatcher-like object whose `handlerMappings` collection carries the
 * registered handler mappings (e.g. an `AbstractDispatcher`).
 *
 * @example
 * ```ts
 * const value = {} as InspectDispatcherLike;
 * ```
 */
export interface InspectDispatcherLike {
    /** The registered handler mappings, in dispatch precedence order. */
    readonly handlerMappings: readonly unknown[];
}

/**
 * A source of declarative routes: a `RouteRegistry`, an iterable of keyed
 * `[key, RouteDefinition]` entries (the shape `RouteRegistry.entries()`
 * yields), an iterable of bare `RouteDefinition`s, or explicit
 * {@link InspectRoute} descriptors.
 *
 * @example
 * ```ts
 * type _Alias = RouteSource;
 * ```
 */
export type RouteSource =
    | RouteRegistry
    | Iterable<[string, RouteDefinition]>
    | Iterable<RouteDefinition>
    | Iterable<InspectRoute>;

/**
 * A source of handler mappings: one or more mapping tables, or a dispatcher
 * whose `handlerMappings` are inspected.
 *
 * @example
 * ```ts
 * type _Alias = MappingSource;
 * ```
 */
export type MappingSource = readonly InspectMappingTable[] | InspectMappingTable | InspectDispatcherLike;

/**
 * The input to {@link "inspect-application".inspectApplication | inspectApplication}.
 *
 * @example
 * ```ts
 * const value = {} as InspectInput;
 * ```
 */
export interface InspectInput {
    /** The application context to inspect. */
    context: ApplicationContext;
    /**
     * Declarative routes. Omitted ⇒ the context's `routeRegistry` entry (set by
     * `@ndigo/boot`) is read when it has one; otherwise the manifest has no
     * routes.
     */
    routes?: RouteSource;
    /**
     * Handler mappings. Omitted ⇒ the context's `DISPATCHER` entry is read
     * when it has one; otherwise the manifest has no mappings.
     */
    mappings?: MappingSource;
    /** Configuration-properties classes whose declared keys are enumerated. */
    configurationClasses?: Function[];
    /**
     * The application's job-handler registry (`JOB_HANDLER_REGISTRY`), or any
     * structural equivalent. Omitted ⇒ the manifest has no jobs.
     */
    jobs?: InspectJobSource;
    /** A fixed `generatedAt` timestamp (ISO 8601), for deterministic output. */
    now?: string;
}
