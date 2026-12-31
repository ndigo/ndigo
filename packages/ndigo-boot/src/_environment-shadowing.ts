/**
 * Boot-time detection of partial top-level object overrides: precedence is per
 * top-level key, so a higher source with only some sibling keys silently hides
 * the rest of the lower source's subtree. Dotted environment aliases and
 * nested config files hit this often; warn loudly instead of dropping values
 * silently.
 */
import type { ConfigurableEnvironment, PropertySource } from '@ndigo/context';
import { getLogger } from '@ndigo/log';

const logger = getLogger('ndigo-boot:environment');

/** One nested-key conflict between a higher and a lower property source. */
export interface ShadowedPropertyOverride {
    /** Name of the higher-precedence source that owns the partial object. */
    readonly higherSource: string;
    /** Name of the lower-precedence source whose sibling keys are hidden. */
    readonly lowerSource: string;
    /** Top-level key both sources define as an object. */
    readonly topLevelKey: string;
    /** Dotted leaf keys from the lower source missing in the higher object. */
    readonly shadowedKeys: readonly string[];
}

/**
 * Finds partial nested object overrides across ordered property sources.
 *
 * @param sources - Property sources in precedence order (first wins).
 * @returns Conflicts where a higher object hides lower sibling keys.
 */
export function findShadowedPropertyOverrides(sources: readonly PropertySource[]): ShadowedPropertyOverride[] {
    const conflicts: ShadowedPropertyOverride[] = [];
    for (let higherIndex = 0; higherIndex < sources.length; higherIndex += 1) {
        const higher = sources[higherIndex];
        if (higher === undefined) continue;
        for (let lowerIndex = higherIndex + 1; lowerIndex < sources.length; lowerIndex += 1) {
            const lower = sources[lowerIndex];
            if (lower === undefined) continue;
            const higherProperties = higher.properties as Record<string, unknown>;
            for (const [key, lowerValue] of Object.entries(lower.properties)) {
                if (!isPlainObject(lowerValue) || !Object.hasOwn(higherProperties, key)) continue;
                const higherValue = higherProperties[key];
                if (!isPlainObject(higherValue)) continue;
                const shadowedKeys = collectLeafSegments(lowerValue)
                    .filter((segments) => segments.length > 0)
                    .filter((segments) => !hasSegments(higherValue, segments))
                    .map((segments) => [key, ...segments].join('.'));
                if (shadowedKeys.length > 0) {
                    conflicts.push({
                        higherSource: higher.name,
                        lowerSource: lower.name,
                        topLevelKey: key,
                        shadowedKeys,
                    });
                }
            }
        }
    }
    return conflicts;
}

/**
 * Logs a warning for each partial nested object override in the environment.
 *
 * @param environment - The prepared boot environment.
 */
export function warnOnShadowedPropertyOverrides(environment: ConfigurableEnvironment): void {
    for (const conflict of findShadowedPropertyOverrides(environment.getPropertySources().toArray())) {
        const keyLabel = conflict.shadowedKeys.length === 1 ? 'key' : 'keys';
        logger.warn(
            `Property source "${conflict.higherSource}" defines top-level "${conflict.topLevelKey}" as an object ` +
                `that shadows ${keyLabel} from "${conflict.lowerSource}": ${conflict.shadowedKeys.join(', ')}. ` +
                'Precedence applies per top-level key — include all sibling keys in the higher source ' +
                '(for example via additional NDIGO_PROP_* aliases) or merge them into one source.'
        );
    }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function collectLeafSegments(value: unknown, prefix: readonly string[] = []): string[][] {
    if (!isPlainObject(value)) return [[...prefix]];
    const entries = Object.entries(value);
    if (entries.length === 0) return [[...prefix]];
    return entries.flatMap(([key, child]) => collectLeafSegments(child, [...prefix, key]));
}

function hasSegments(value: unknown, segments: readonly string[]): boolean {
    let cursor: unknown = value;
    for (const segment of segments) {
        if (!isPlainObject(cursor) || !Object.hasOwn(cursor, segment)) return false;
        cursor = cursor[segment];
    }
    return true;
}
