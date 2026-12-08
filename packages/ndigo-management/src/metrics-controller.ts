/**
 * Serves the merged metric snapshot under `/metrics` in Prometheus and JSON form.
 */
import { getMapping, requestMapping, parameters, headerValue } from '@ndigo/dispatcher';
import { MediaType } from '@ndigo/core';
import { ResponseEntity } from '@ndigo/platform-node';
import { ResponseStatuses } from '@ndigo/http';
import { getMetricSnapshotProvider, renderMetricJson, renderPrometheusText } from '@ndigo/telemetry';
import { ApplicationContext, AsApplicationContextAware } from '@ndigo/context';
import { Null } from '@ndigo/core';
import { readManagementSettings } from './management-properties';

/**
 * The wire content type for the Prometheus text exposition document
 * (the versioned media type the scraper understands).
 */
const PROMETHEUS_TEXT_CONTENT_TYPE = 'text/plain; version=0.0.4; charset=utf-8';

/**
 * Options for {@link MetricsController}.
 *
 * @example
 * ```ts
 * const options: MetricsControllerOptions = { unitSuffixes: false };
 * ```
 */
export interface MetricsControllerOptions {
    /**
     * Whether Prometheus exposition names carry the unit suffix derived from
     * the metric unit. Programmatic override of
     * `management.endpoints.metrics.unitSuffixes`; when omitted the
     * configuration section decides (default `true`).
     */
    readonly unitSuffixes?: boolean;
}

/**
 * Whether an `Accept` header explicitly prefers the JSON projection: the single best-acceptable entry decides, ties keep header order,
 * malformed weights fall back to `1`. A JSON media type
 * (`application/json` or any `application/*+json` suffix) selects JSON;
 * everything else — absent headers, wildcard accepts, `text/plain`,
 * browsers — selects the Prometheus text document.
 *
 * @param accept - The `Accept` header value, if any.
 * @returns `true` when the best acceptable entry is a JSON media type.
 *
 * @example
 * ```ts
 * prefersJsonView('application/json'); // true
 * prefersJsonView('text/plain'); // false
 * ```
 */
export function prefersJsonView(accept: string | undefined): boolean {
    let best: MediaType | undefined;
    let bestQuality = 0;

    for (const entry of MediaType.parseAccept(accept)) {
        const quality = entry.qualityFactor;
        if (quality <= 0 || quality < bestQuality) {
            continue;
        }
        if (quality > bestQuality || best === undefined) {
            best = entry;
            bestQuality = quality;
        }
    }

    return best !== undefined && best.type === 'application' && (best.subtype === 'json' || best.suffix === 'json');
}

/**
 * Serves the merged metric snapshot under `/metrics`: every registered
 * `MetricSnapshotProvider` plus the management fallback, one plane in two
 * wire forms. An `Accept: application/json` (or `*+json`) header selects the
 * JSON projection; every other request receives the Prometheus text
 * exposition document with `Content-Type: text/plain; version=0.0.4`.
 * When no snapshot source is registered (no telemetry configured), the
 * endpoint answers the classic error document.
 *
 * @example
 * ```ts
 * import { ManagementAutoConfiguration } from '@ndigo/management';
 * import { MetricsController } from '@ndigo/management';
 *
 * const configuration = new ManagementAutoConfiguration();
 * const controller = new MetricsController();
 *
 * console.log(configuration.metricAggregator().featureNames); // []
 * console.log(await controller.metrics('application/json')); // { metrics: {} }
 * ```
 */
@requestMapping('/metrics')
export class MetricsController extends AsApplicationContextAware(Null) {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "MetricsController".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object MetricsController]"
     */
    get [Symbol.toStringTag](): string {
        return 'MetricsController';
    }

    /** The application context injected by the aware mixin. */
    readonly applicationContext!: ApplicationContext;

    readonly #unitSuffixes: boolean | undefined;

    constructor(options: MetricsControllerOptions = {}) {
        super(); // AsApplicationContextAware mixin base (Null)
        this.#unitSuffixes = options.unitSuffixes;
    }

    /**
     * Returns the metric snapshot in the negotiated wire form.
     *
     * @param accept - The `Accept` header value (absent for socket/bare calls).
     * @returns The Prometheus text document, the JSON projection, or the
     *   no-source error document.
     */
    @getMapping('/')
    @parameters({ accept: headerValue('Accept') })
    async metrics(accept?: string) {
        const provider = getMetricSnapshotProvider();
        if (!provider) {
            return { error: 'No metric source wired' };
        }

        const snapshots = await provider.snapshot();
        if (prefersJsonView(accept)) {
            return renderMetricJson(snapshots);
        }
        const settings = readManagementSettings(this.applicationContext?.environment);
        return new ResponseEntity(
            renderPrometheusText(snapshots, {
                unitSuffixes: this.#unitSuffixes ?? settings.endpoints.metrics.unitSuffixes,
            }),
            ResponseStatuses.OK,
            {
                'Content-Type': PROMETHEUS_TEXT_CONTENT_TYPE,
            }
        );
    }
}
