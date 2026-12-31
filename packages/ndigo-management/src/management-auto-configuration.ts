/**
 * Auto-configuration for management endpoints.
 *
 * Registers:
 * - a shared {@link FeatureMetricAggregator} entry (consumed by any feature
 *   using `counted` / `FeatureMetricAggregator`); the same aggregator also
 * becomes the **fallback** metric snapshot source, so `/metrics`
 *   serves feature metrics even without a telemetry pull reader — a
 *   registered reader (prometheus exporter) merges on top of the fallback
 * - a {@link HealthRegistry} with the {@link TelemetryHealthIndicator} wired
 * - the `/metrics`, `/health`, `/info`, `/loggers`, `/env` and `/configprops`
 *   controllers — everything except `/metrics` and `/health` only when the
 *   exposure model includes it, so nothing new is served without operator action
 *
 * Register alongside `NodeAutoConfiguration` in a Node application:
 *
 * ```ts
 * const app = new ApplicationBuilder([NodeAutoConfiguration, ManagementAutoConfiguration]);
 * ```
 *
 * The endpoints are **open by default** — on an untrusted network, pass an
 * *unconditional* guard (the shipped `BearerTokenGuard`, or any token-presence
 * / token-adapter `RouteHandlerInterceptor`; metadata-driven guards like the
 * auth-server's `AuthRouteGuard` cannot protect these handlers, which carry no
 * `@authenticated`/`@authorized` metadata) to
 * `ManagementAutoConfiguration(options)` so the management routes require
 * authentication, and/or firewall the management routes at the network
 * boundary. `accessGuardExclude` leaves selected endpoints (e.g. `health`)
 * outside the guard; app-owned mappings can attach the same scoping with
 * `attachManagementGuard` / `scopeGuardToPaths`.
 *
 * @example
 * ```ts
 * const autoConfiguration = new ManagementAutoConfiguration({ redactHealthErrors: true });
 * ```
 */
import { configuration, entry, AsApplicationContextAware, type ApplicationContext } from '@ndigo/context';
import { Null } from '@ndigo/core';
import { type RouteHandlerInterceptor, type RouteHandlerMethod, RadixMetadataHandlerMapping } from '@ndigo/dispatcher';
import type { Route } from '@ndigo/router';
import { SecurityHeadersRouteHandlerInterceptor } from '@ndigo/platform-node';
import {
    FeatureMetricAggregator,
    FeatureMetricAggregatorProvider,
    getFallbackMetricSnapshotProvider,
    setFallbackMetricSnapshotProvider,
} from '@ndigo/telemetry';
import { HealthRegistry } from './health';
import { InfoRegistry, RuntimeInfoContributor, FrameworkInfoContributor, BuildInfoContributor } from './info';
import { InfoController } from './info-controller';
import { MetricsController } from './metrics-controller';
import { HealthController } from './health-controller';
import { TelemetryHealthIndicator } from './telemetry-health-indicator';
import { HEALTH_REGISTRY } from './health-registry-tokens';
import { INFO_REGISTRY } from './info-registry-tokens';
import { METRIC_AGGREGATOR } from './metric-aggregator-tokens';
import { LoggersController } from './loggers-controller';
import { EnvironmentController } from './environment-controller';
import { ConfigurationPropertiesController } from './configuration-properties-controller';
import { endpointPath, MANAGEMENT_ENDPOINT_IDS } from './management-properties';
import { resolveManagementGuardPaths, scopeGuardToPaths } from './management-guard-paths';
import { MANAGEMENT_EXPOSURE, ManagementExposureProvider, type ManagementExposure } from './management-exposure';

/**
 * Auto-configuration for management endpoints.
 *
 * @example
 * ```ts
 * import { ManagementAutoConfiguration } from '@ndigo/management';
 *
 * const configuration = new ManagementAutoConfiguration({ redactHealthErrors: false });
 * const registry = configuration.healthRegistry();
 * const status = await registry.checkAll();
 *
 * console.log(registry.names); // ['telemetry']
 * console.log(status.status); // 'UP'
 * ```
 */
@configuration
export class ManagementAutoConfiguration extends AsApplicationContextAware(Null) {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "ManagementAutoConfiguration".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object ManagementAutoConfiguration]"
     */
    get [Symbol.toStringTag](): string {
        return 'ManagementAutoConfiguration';
    }

    /** The application context injected by the aware mixin. */
    readonly applicationContext!: ApplicationContext;
    readonly #accessGuard: RouteHandlerInterceptor | undefined;
    readonly #accessGuardExclude: readonly string[] | undefined;
    readonly #redactHealthErrors: boolean;
    readonly #exposure: { include?: string[]; exclude?: string[] } | undefined;
    readonly #configurationClasses: Array<new () => unknown>;
    readonly #prometheusUnitSuffixes: boolean | undefined;
    readonly #buildInfoPath: string | false;
    readonly #metricAggregator = new FeatureMetricAggregator();
    /** The fallback provider this configuration installs (and clears). */
    readonly #fallbackMetricSnapshot = new FeatureMetricAggregatorProvider(this.#metricAggregator);

    constructor(init: ManagementAutoConfigurationInit = {}) {
        super(); // AsApplicationContextAware mixin base (Null)
        // This configuration's aggregator doubles as the process's fallback
        // metric snapshot source — eager (constructor, not the entry
        // resolution), so `/metrics` never dead-ends before the aggregator
        // entry is first requested. A telemetry pull reader registered via
        // `configureTelemetry` merges on top of it.
        setFallbackMetricSnapshotProvider(this.#fallbackMetricSnapshot);
        // Scoped to the management paths at refresh — attached to this
        // configuration's management mapping (or an app-owned mapping via
        // attachManagementGuard), the guard must never deny non-management
        // routes.
        this.#accessGuard = init.accessGuard;
        this.#accessGuardExclude = init.accessGuardExclude;
        this.#redactHealthErrors = init.redactHealthErrors ?? true;
        this.#exposure = init.exposure;
        this.#prometheusUnitSuffixes = init.prometheusUnitSuffixes;
        this.#buildInfoPath = init.buildInfoPath ?? 'build-info.json';
        // (The controller entries are constructed per entry call below — the
        // container processes the values it receives and dispatches the
        // processed entries, so the mapping never holds raw instances.)
        this.#configurationClasses = init.configurationClasses ?? [];
    }

    /**
     * Registers the context teardown that drops the process-global fallback
     * metric source this configuration installed.
     *
     * The fallback is module-scoped (it backs `/metrics` before any telemetry
     * reader exists), so a closed context must clear it or it would keep the
     * aggregator — and through it the whole context — reachable forever, and
     * a second application would serve the first one's metrics.
     *
     * @param applicationContext - The owning application context.
     */
    override setApplicationContext(applicationContext: ApplicationContext): void {
        super.setApplicationContext(applicationContext);
        applicationContext.on('context:destroy', () => {
            // Only clear our own provider: a later application may have
            // replaced it in the meantime.
            if (getFallbackMetricSnapshotProvider() === this.#fallbackMetricSnapshot) {
                setFallbackMetricSnapshotProvider(undefined);
            }
        });
    }

    /**
     * The shared feature-metric aggregator backing `/metrics`.
     *
     * @returns The shared aggregator.
     */
    @entry(METRIC_AGGREGATOR)
    metricAggregator(): FeatureMetricAggregator {
        return this.#metricAggregator;
    }

    /**
     * The health registry, pre-wired with the telemetry indicator (which
     * reads the shared aggregator at check time). Registered once at context
     * refresh — never mutated per request.
     *
     * @returns The registry.
     */
    @entry(HEALTH_REGISTRY)
    healthRegistry(): HealthRegistry {
        const registry = new HealthRegistry({ redactHealthErrors: this.#redactHealthErrors });
        registry.register(new TelemetryHealthIndicator(this.#metricAggregator));
        return registry;
    }

    /**
     * Serves `/metrics` (the guard from options applies at the dispatch
     * level, see {@link ManagementAutoConfiguration.handlerMappings}).
     *
     * @returns The metrics controller.
     */
    @entry()
    metricsController(): MetricsController {
        return new MetricsController({ unitSuffixes: this.#prometheusUnitSuffixes });
    }

    /**
     * Serves `/health`.
     *
     * @returns The health controller.
     */
    @entry()
    healthController(): HealthController {
        return new HealthController();
    }

    /**
     * The `/info` registry, pre-wired with the runtime and framework
     * contributors and the optional build-info document.
     *
     * @returns The info registry.
     */
    @entry(INFO_REGISTRY)
    infoRegistry(): InfoRegistry {
        const registry = new InfoRegistry();
        registry.register(new RuntimeInfoContributor());
        registry.register(new FrameworkInfoContributor());
        if (this.#buildInfoPath !== false) {
            registry.register(new BuildInfoContributor(this.#buildInfoPath));
        }
        return registry;
    }

    /**
     * Serves `/info`.
     *
     * @returns The info controller.
     */
    @entry()
    infoController(): InfoController {
        return new InfoController(this.#exposure);
    }

    /**
     * The `/loggers` controller entry: decorator-registered, so
     * handler detection dispatches the context-processed instance.
     *
     * @returns The loggers controller.
     */
    @entry()
    loggersController(): LoggersController {
        return new LoggersController(this.#exposure);
    }

    /**
     * The `/env` controller entry.
     *
     * @returns The environment controller.
     */
    @entry()
    environmentController(): EnvironmentController {
        return new EnvironmentController(this.#exposure);
    }

    /**
     * The `/configprops` controller entry.
     *
     * @returns The configuration-properties controller.
     */
    @entry()
    configurationPropertiesController(): ConfigurationPropertiesController {
        return new ConfigurationPropertiesController(this.#configurationClasses, this.#exposure);
    }

    /**
     * The effective management endpoint exposure snapshot, published under
     * {@link MANAGEMENT_EXPOSURE} for introspection: `@ndigo/inspect` reads it
     * to report `management.endpoints` (and `ndigo routes --json` includes it)
     * without booting the app's HTTP surface.
     *
     * @returns The exposure snapshot provider.
     */
    @entry(MANAGEMENT_EXPOSURE)
    managementExposure(): ManagementExposure {
        return new ManagementExposureProvider(this.#exposure);
    }

    /**
     * The metadata handler mapping(s): the default security-header set is
     * prepended (same instance shape as the platform mapping — the served
     * management routes otherwise bypass the interceptor attached to the
     * *platform* mapping), the management-path guard pushed onto the
     * interceptor chain when present, and the controllers detected through
     * it like every other decorator-driven handler (detection
     * registers the *processed* entry, so the handlers run with their
     * context wired). Declared as the `handlerMappings` collection (the
     * resolution the strategy checks first), so it is immune to
     * registration-order clobbering by `NodeAutoConfiguration.handlerMapping`.
     *
     * Exposure is enforced **per request** inside the controllers: a disabled endpoint answers 404, and its path is covered by the
     * guard like every other management route — same wire behavior as not
     * registering it.
     *
     * @returns The metadata mapping (security headers default-on, guard-attached when configured).
     */
    @entry()
    handlerMappings(): RadixMetadataHandlerMapping[] {
        const paths = Object.freeze(
            MANAGEMENT_ENDPOINT_IDS.map((id) => endpointPath(id)).filter((path): path is string => path !== undefined)
        );
        const mapping = new ManagementHandlerMapping(paths);
        mapping.interceptors.unshift(new SecurityHeadersRouteHandlerInterceptor());
        if (this.#accessGuard) {
            const guardPaths = resolveManagementGuardPaths({ exclude: this.#accessGuardExclude });
            if (guardPaths.length > 0) {
                mapping.interceptors.push(scopeGuardToPaths(this.#accessGuard, guardPaths));
            }
        }
        return [mapping];
    }
}

/**
 * Options for {@link ManagementAutoConfiguration}.
 *
 * @example
 * ```ts
 * const options: ManagementAutoConfigurationInit = { exposure: { include: ['health'] } };
 * ```
 */
export interface ManagementAutoConfigurationInit {
    /**
     * Optional access guard for the exposed management endpoints. When set,
     * every request to those routes must pass the guard or is denied before
     * the handler runs; when omitted the endpoints are **open to any
     * caller** (default posture — documented in the package README).
     *
     * **Recommendation:** the management handlers carry no
     * `@authenticated`/`@authorized` metadata, so a metadata-driven guard
     * (e.g. the auth-server's `AuthRouteGuard`, which derives every
     * requirement from handler metadata) would always permit these
     * endpoints. Use an **unconditional** guard that checks the request
     * itself — a token-presence or token-adapter guard.
     */
    accessGuard?: RouteHandlerInterceptor;
    /**
     * Management endpoints to leave **outside** `accessGuard`. Entries are
     * endpoint ids (`'health'`) or root paths (`'/health'`); for example
     * `accessGuardExclude: ['health']` guards `/info`, `/loggers`, `/env`,
     * `/configprops` (and `/metrics`) while keeping `/health` open for
     * orchestrator probes. Default `[]` — the guard covers every management
     * path, exposed or not. Unknown non-path endpoint ids throw at refresh.
     */
    accessGuardExclude?: readonly string[];
    /**
     * Whether thrown health-indicator errors are redacted on `/health`
     *. Default `true`: the status stays `DOWN` and the component
     * name is preserved, but the exception text is replaced with
     * {@link health.HEALTH_ERROR_REDACTED | HEALTH_ERROR_REDACTED} so indicator internals never reach the
     * wire. Set `false` to expose the raw error messages (only sensible
     * behind the `accessGuard`).
     */
    redactHealthErrors?: boolean;
    /**
     * Endpoint exposure override: wins over any
     * `management.endpoints.exposure` section. `include` lists the endpoint
     * ids to serve (`'*'` = all), `exclude` withholds; the default is
     * `["health", "metrics"]`.
     */
    exposure?: { include?: string[]; exclude?: string[] };
    /**
     * Whether `/metrics` Prometheus exposition names carry the unit suffix
     * derived from the meter unit (`s` → `_seconds`, `By` → `_bytes`).
     * Overrides `management.endpoints.metrics.unitSuffixes`; when omitted the
     * configuration section decides (default `true`). Set `false` when
     * dashboards or alerts key on the declared instrument names.
     */
    prometheusUnitSuffixes?: boolean;
    /**
     * Path to the optional `build-info.json` document served under `/info`,
     * resolved against `process.cwd()`. Default `'build-info.json'`; set
     * `false` to disable the built-in build contributor. Only
     * `app.{name,version}`, `git.{commit,branch,tag,dirty}` and `builtAt`
     * are projected from the file — any other key is discarded.
     */
    buildInfoPath?: string | false;
    /**
     * The `@configurationProperties` classes `/configprops` enumerates
     * (declared keys + conversion types only — values are never read).
     * The same explicit list `@ndigo/inspect` takes.
     */
    configurationClasses?: Array<new () => unknown>;
}

/**
 * Whether a route path is a management endpoint or below one
 * (`/health`, `/health/liveness`, …).
 */
function isManagementPath(path: string, paths: readonly string[]): boolean {
    const normalized = path.startsWith('/') ? path : `/${path}`;
    for (const prefix of paths) {
        if (normalized === prefix || normalized.startsWith(`${prefix}/`)) return true;
    }
    return false;
}

/**
 * Handler mapping scoped to the management endpoints.
 *
 * The base mapping's `init()` registers every decorated controller, and the
 * dispatcher resolves mappings in order: an unscoped management mapping
 * claimed application routes first and served them with only its own
 * interceptors, bypassing the platform mapping's session restore,
 * `AuthRouteGuard`, and `@whenFeature` gate (#1223 — the same root cause as
 * the OpenAPI docs mapping in #1088). Declining non-management paths lets the
 * next mapping resolve them with the full platform chain.
 */
class ManagementHandlerMapping extends RadixMetadataHandlerMapping {
    readonly #paths: readonly string[];

    /**
     * @param paths - The management endpoint paths this mapping may claim.
     */
    constructor(paths: readonly string[]) {
        super();
        this.#paths = paths;
    }

    /**
     * Claims only management routes; everything else falls through.
     *
     * @param route - The route being resolved.
     * @returns The handler for a management route, or `null`.
     */
    protected override _getHandler(route: Route): RouteHandlerMethod | null {
        return isManagementPath(route.path, this.#paths) ? super._getHandler(route) : null;
    }
}
