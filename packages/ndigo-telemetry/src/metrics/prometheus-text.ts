/**
 * Renders metric snapshots in the Prometheus text exposition format
 *. The projection rules:
 * - `sum` snapshots → `* counter` lines;
 * - `gauge` snapshots → `* gauge` lines;
 * - `histogram` snapshots → a `<name>_count` counter plus a `<name>_sum`
 *   gauge per point (the exposition format has no histogram type; count+sum
 *   is the stable projection Grafana/alerting consume — mean = sum / count);
 * - OTel instrument names are emitted via {@link sanitizePrometheusName}
 *   and attribute keys via {@link sanitizePrometheusLabelName} (invalid
 *   characters become `_` — the exposition grammar is
 *   `[a-zA-Z_:][a-zA-Z0-9_:]*` for metric names and
 *   `[a-zA-Z_][a-zA-Z0-9_]*` for label names, neither of which allows dots);
 * - exposition names carry the unit suffix Prometheus conventions derive
 *   from the snapshot unit (`s` → `_seconds`, `By` → `_bytes`; see
 *   {@link prometheusUnitSuffix}) unless {@link PrometheusTextOptions.unitSuffixes}
 *   turns it off. A name that already ends in the suffix keeps it once.
 *   Counter names keep their declared form: the 0.0.4 text format has no
 *   `_total` requirement, and the histogram projection already appends
 *   `_count`/`_sum` (an OpenMetrics `_total` mode is a separate change);
 * - attribute maps are emitted in sorted key order with grammar escaping
 *   (`\` → `\\`, `"` → `\"`, newline → `\n`); only scalar values
 *   (string/number/boolean) render — non-scalar attribute values are
 *   skipped, matching what the aggregation layer emits in practice.
 *
 * Deterministic output is the testable contract: the same snapshot array
 * always renders the same document.
 */
import type { AttributeValue } from '@opentelemetry/api';
import { MetricSnapshot } from './metric-snapshot';

const invalidMetricNameCharacter = /[^a-zA-Z0-9_:]/g;
const invalidLabelNameCharacter = /[^a-zA-Z0-9_]/g;

/**
 * Sanitizes an OTel instrument name to the Prometheus metric-name grammar
 * `[a-zA-Z_:][a-zA-Z0-9_:]*`: every invalid character (dots included) becomes
 * `_`, and a leading digit gains an `_` prefix.
 *
 * @param name - The instrument name.
 * @returns The Prometheus-safe metric name.
 *
 * @example
 * ```ts
 * sanitizePrometheusName('http.server.request.duration'); // 'http_server_request_duration'
 * ```
 */
export function sanitizePrometheusName(name: string): string {
    const sanitized = name.replace(invalidMetricNameCharacter, '_');
    return sanitized.length > 0 && !/^[a-zA-Z_:]/u.test(sanitized) ? `_${sanitized}` : sanitized;
}

/**
 * Sanitizes an attribute key to the Prometheus label-name grammar
 * `[a-zA-Z_][a-zA-Z0-9_]*` (no dots, no colons): every invalid character
 * becomes `_`, and a leading digit gains an `_` prefix.
 *
 * @param name - The attribute key.
 * @returns The Prometheus-safe label name.
 *
 * @example
 * ```ts
 * sanitizePrometheusLabelName('http.request.method'); // 'http_request_method'
 * ```
 */
export function sanitizePrometheusLabelName(name: string): string {
    const sanitized = name.replace(invalidLabelNameCharacter, '_');
    return sanitized.length > 0 && !/^[a-zA-Z_]/u.test(sanitized) ? `_${sanitized}` : sanitized;
}

/**
 * The OTel/UCUM unit → Prometheus suffix table. Units follow the
 * Prometheus convention of a plural unit suffix; dimensionless units map
 * to their conventional names (`1` → `_ratio`, `%` → `_percent`) and
 * annotation units add nothing.
 */
const UNIT_SUFFIXES: Readonly<Record<string, string>> = Object.freeze({
    s: '_seconds',
    ms: '_milliseconds',
    us: '_microseconds',
    ns: '_nanoseconds',
    By: '_bytes',
    KiBy: '_kibibytes',
    MiBy: '_mebibytes',
    GiBy: '_gibibytes',
    TiBy: '_tebibytes',
    KBy: '_kilobytes',
    MBy: '_megabytes',
    GBy: '_gigabytes',
    TBy: '_terabytes',
    m: '_meters',
    g: '_grams',
    kg: '_kilograms',
    V: '_volts',
    A: '_amperes',
    J: '_joules',
    W: '_watts',
    Cel: '_celsius',
    Hz: '_hertz',
    '1': '_ratio',
    '%': '_percent',
});

/**
 * Returns the Prometheus unit suffix for an OTel/UCUM unit code: `s` →
 * `_seconds`, `By` → `_bytes`, `{request}` → none. Annotation units
 * (`{...}`), an empty unit and any unit outside the table yield an empty
 * string.
 *
 * @param unit - The snapshot unit code.
 * @returns The suffix (including the leading `_`), or an empty string.
 *
 * @example
 * ```ts
 * prometheusUnitSuffix('s'); // '_seconds'
 * prometheusUnitSuffix('{request}'); // ''
 * ```
 */
export function prometheusUnitSuffix(unit: string): string {
    if (unit.startsWith('{') && unit.endsWith('}')) {
        return '';
    }
    return UNIT_SUFFIXES[unit] ?? '';
}

/**
 * Options for {@link renderPrometheusText}.
 *
 * @example
 * ```ts
 * const options: PrometheusTextOptions = { unitSuffixes: false };
 * ```
 */
export interface PrometheusTextOptions {
    /**
     * Whether exposition names carry the unit suffix derived from the
     * snapshot unit. Default `true` (Prometheus convention). Set `false`
     * when existing dashboards or alerts key on the declared instrument
     * names.
     */
    readonly unitSuffixes?: boolean;
}

/** The sanitized exposition name, with the unit suffix applied once. */
function expositionName(snapshot: MetricSnapshot, unitSuffixes: boolean): string {
    const name = sanitizePrometheusName(snapshot.name);
    if (!unitSuffixes) {
        return name;
    }
    const suffix = prometheusUnitSuffix(snapshot.unit);
    return suffix.length === 0 || name.endsWith(suffix) ? name : `${name}${suffix}`;
}

function escapeString(value: string): string {
    return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

function scalarLiteral(value: AttributeValue): string | undefined {
    if (typeof value === 'string') {
        return `"${escapeString(value)}"`;
    }
    if (typeof value === 'number' || typeof value === 'boolean') {
        return String(value);
    }
    return undefined;
}

/**
 * Renders the attribute set as `{k="v",...}` in sorted key order. Only
 * scalar values render; empty sets render as `{}`. Keys pass through
 * {@link sanitizePrometheusLabelName} — an attribute key outside the
 * exposition grammar would otherwise produce a malformed document — and a
 * sanitized collision within one set keeps the first key.
 *
 * @param attributes - The point's attribute set.
 * @returns The rendered `{k="v",...}` attribute block.
 *
 * @example
 * ```ts
 * renderPrometheusAttributes();
 * ```
 */
export function renderPrometheusAttributes(attributes: Readonly<Record<string, AttributeValue>>): string {
    const parts: string[] = [];
    const seen = new Set<string>();
    for (const key of Object.keys(attributes as object).sort() as string[]) {
        const name = sanitizePrometheusLabelName(key);
        if (seen.has(name)) continue;
        seen.add(name);
        const literal = scalarLiteral(attributes[key]);
        if (literal !== undefined) {
            parts.push(`${name}=${literal}`);
        }
    }
    return parts.length === 0 ? '{}' : `{${parts.join(',')}}`;
}

function dataLine(name: string, attributes: Readonly<Record<string, AttributeValue>>, value: number): string {
    return `${name}${renderPrometheusAttributes(attributes)} ${String(value)}`;
}

/**
 * Renders a snapshot array to a Prometheus text document. An empty snapshot
 * array renders an empty document.
 *
 * @param snapshots - The snapshot array to render.
 * @param options - Render options; unit suffixes are on by default.
 * @returns The exposition-format document (trailing newline, never a bare join).
 *
 * @example
 * ```ts
 * renderPrometheusText([], { unitSuffixes: false });
 * ```
 */
export function renderPrometheusText(
    snapshots: readonly MetricSnapshot[],
    options: PrometheusTextOptions = {}
): string {
    const lines: string[] = [];
    const seenNames = new Set<string>();
    const unitSuffixes = options.unitSuffixes ?? true;

    for (const snapshot of snapshots) {
        if (snapshot.type === 'histogram') {
            const baseName = expositionName(snapshot, unitSuffixes);
            const countName = `${baseName}_count`;
            const sumName = `${baseName}_sum`;
            // REV-004: two instruments whose names differ only in
            // non-grammar characters sanitize to the same exposition name —
            // the document would carry duplicate metric names (scrapers
            // reject/overwrite). First wins; the JSON view keeps both.
            if (seenNames.has(countName) || seenNames.has(sumName)) {
                continue;
            }
            seenNames.add(countName);
            seenNames.add(sumName);
            lines.push(`# TYPE ${countName} counter`);
            if (snapshot.description.length > 0) {
                lines.push(`# HELP ${countName} ${snapshot.description.replace(/\n/g, ' ')}`);
            }
            for (const point of snapshot.points) {
                if (point.value.kind !== 'histogram') {
                    continue;
                }
                lines.push(dataLine(countName, point.attributes, point.value.count));
            }
            lines.push(`# TYPE ${sumName} gauge`);
            for (const point of snapshot.points) {
                if (point.value.kind !== 'histogram' || point.value.sum === undefined) {
                    continue;
                }
                lines.push(dataLine(sumName, point.attributes, point.value.sum));
            }
            continue;
        }

        const type = snapshot.type === 'gauge' ? 'gauge' : 'counter';
        const name = expositionName(snapshot, unitSuffixes);
        if (seenNames.has(name)) {
            continue;
        }
        seenNames.add(name);
        lines.push(`# TYPE ${name} ${type}`);
        if (snapshot.description.length > 0) {
            lines.push(`# HELP ${name} ${snapshot.description.replace(/\n/g, ' ')}`);
        }
        for (const point of snapshot.points) {
            if (point.value.kind !== 'scalar') {
                continue;
            }
            lines.push(dataLine(name, point.attributes, point.value.value));
        }
    }

    return lines.length === 0 ? '' : `${lines.join('\n')}\n`;
}
