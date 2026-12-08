/**
 * Merges metric snapshot arrays from several sources into the one plane the
 * `/metrics` endpoint serves.
 */
import type { AttributeValue } from '@opentelemetry/api';
import type { MetricPoint, MetricSnapshot } from './metric-snapshot';

interface MutableSnapshotEntry {
    readonly name: string;
    readonly description: string;
    readonly unit: string;
    readonly type: MetricSnapshot['type'];
    readonly points: MetricPoint[];
    readonly series: Set<string>;
}

/**
 * A canonical key for one attribute series: keys sorted, values serialized
 * with their JSON type intact (`1`, `"1"`, `true` and `[1]` stay distinct).
 *
 * @param attributes - The point's attribute set.
 * @returns The canonical series key.
 */
function attributeSeriesKey(attributes: Readonly<Record<string, AttributeValue>>): string {
    return JSON.stringify(
        Object.keys(attributes)
            .sort()
            .map((key) => [key, attributes[key]])
    );
}

/** Whether a point carries the aggregation kind the merged entry owns. */
function isCompatiblePoint(type: MetricSnapshot['type'], point: MetricPoint): boolean {
    return type === 'histogram' ? point.value.kind === 'histogram' : point.value.kind === 'scalar';
}

/**
 * Appends the entry-compatible points whose attribute series is new.
 *
 * @param entry - The merged entry to extend.
 * @param points - The source snapshot's points, highest precedence first.
 */
function appendPoints(entry: MutableSnapshotEntry, points: readonly MetricPoint[]): void {
    for (const point of points) {
        // A scalar/histogram conflict cannot share one name: the
        // higher-precedence aggregation kind owns it and the incompatible
        // points are dropped rather than rendered as a second type.
        if (!isCompatiblePoint(entry.type, point)) {
            continue;
        }

        const key = attributeSeriesKey(point.attributes);
        // An exact duplicate series keeps the higher-precedence value; new
        // attribute sets from lower sources survive alongside it.
        if (entry.series.has(key)) {
            continue;
        }

        entry.series.add(key);
        entry.points.push(point);
    }
}

/**
 * Merges snapshot arrays into one plane. Sources are ordered highest
 * precedence first; a metric name is first introduced by the
 * highest-precedence source that reports it, and its type, unit, and
 * description stay with that source. Repeated names merge their points:
 * every distinct attribute series survives, while an exact duplicate keeps
 * the higher-precedence value.
 *
 * Pure: the source arrays, snapshots, and points are never mutated.
 *
 * @param sources - Snapshot arrays, highest precedence first.
 * @returns The merged snapshots in first-appearance order.
 *
 * @example
 * ```ts
 * import { mergeMetricSnapshots } from './_metric-snapshot-merge';
 *
 * const merged = mergeMetricSnapshots([readerSnapshots, fallbackSnapshots]);
 * ```
 */
export function mergeMetricSnapshots(sources: readonly (readonly MetricSnapshot[])[]): readonly MetricSnapshot[] {
    const entries: MutableSnapshotEntry[] = [];
    const byName = new Map<string, MutableSnapshotEntry>();

    for (const source of sources) {
        for (const snapshot of source) {
            let entry = byName.get(snapshot.name);

            if (entry === undefined) {
                entry = {
                    name: snapshot.name,
                    description: snapshot.description,
                    unit: snapshot.unit,
                    type: snapshot.type,
                    points: [],
                    series: new Set<string>(),
                };
                byName.set(snapshot.name, entry);
                entries.push(entry);
            }

            appendPoints(entry, snapshot.points);
        }
    }

    return entries.map((entry) => ({
        name: entry.name,
        description: entry.description,
        unit: entry.unit,
        type: entry.type,
        points: entry.points,
    }));
}
