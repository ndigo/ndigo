/**
 * Management endpoint exposure collection for the inspect manifest.
 *
 * Reads the `managementExposure` context entry published by
 * `@ndigo/management`'s `ManagementAutoConfiguration` structurally — this
 * package takes no dependency on the management package (the same posture as
 * jobs). A context without that entry (management not registered) yields no
 * `management` slice.
 */
import type { ApplicationContext } from '@ndigo/context';
import { chainComparisons, compareBy, stringComparator } from '@ndigo/core';
import { like } from '@ndigo/util/types';
import type { InspectManagement, InspectManagementEndpoint } from './types';

/**
 * The context key matching `@ndigo/management`'s `MANAGEMENT_EXPOSURE` token
 * description. Kept as a literal so the manifest package stays independent of
 * the management package.
 */
const MANAGEMENT_EXPOSURE_KEY = 'managementExposure';

/** Whether a value is a well-formed endpoint exposure row. */
function likeEndpointRow(value: unknown): value is InspectManagementEndpoint {
    if (typeof value !== 'object' || value === null) return false;
    const row = value as Record<string, unknown>;
    return typeof row['id'] === 'string' && typeof row['path'] === 'string' && typeof row['exposed'] === 'boolean';
}

/**
 * Collects the effective management endpoint exposure state published on the
 * context, sorted by endpoint id (then path) for deterministic output.
 *
 * @param context - The application context.
 * @returns The management exposure slice, or `undefined` when the context
 *   publishes no exposure source or its shape is invalid.
 *
 * @example
 * ```ts
 * const management = collectManagement(context);
 * console.log(management?.endpoints);
 * ```
 */
export function collectManagement(context: ApplicationContext): InspectManagement | undefined {
    if (!like({ getValue: Function })(context)) return undefined;
    // oxlint-disable-next-line @ndigo/no-string-token-lookup -- structural read of the entry @ndigo/management publishes under this key; no package dependency by design
    const source: unknown = context.getValue(MANAGEMENT_EXPOSURE_KEY);
    if (typeof source !== 'object' || source === null || !('endpoints' in source)) return undefined;
    const endpoints: unknown = (source as { endpoints?: unknown }).endpoints;
    if (!Array.isArray(endpoints)) return undefined;

    const rows = new Map<string, InspectManagementEndpoint>();
    for (const item of endpoints) {
        if (likeEndpointRow(item)) {
            rows.set(`${item.id}\u0000${item.path}`, {
                id: item.id,
                path: item.path,
                exposed: item.exposed,
            });
        }
    }
    return {
        endpoints: [...rows.values()].sort(
            chainComparisons(
                compareBy((row) => row.id, stringComparator.compare),
                compareBy((row) => row.path, stringComparator.compare)
            )
        ),
    };
}
