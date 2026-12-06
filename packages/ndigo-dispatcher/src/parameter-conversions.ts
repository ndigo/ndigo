/**
 * Parameter extractor conversion wrappers.
 */

import type { ParameterExtractor } from './parameter-types';

/**
 * Wraps a parameter extractor to enforce number conversion.
 *
 * @param extractor - The extractor to wrap.
 * @returns The extractor with number conversion.
 * @example asNumber(queryValue('age'))
 */
export function asNumber(extractor: ParameterExtractor): ParameterExtractor {
    return { ...extractor, convertType: { source: String, target: Number } };
}

/**
 * Wraps a parameter extractor to enforce boolean conversion.
 *
 * @param extractor - The extractor to wrap.
 * @returns The extractor with boolean conversion.
 * @example asBoolean(historyStateValue('isActive'))
 */
export function asBoolean(extractor: ParameterExtractor): ParameterExtractor {
    return { ...extractor, convertType: { source: String, target: Boolean } };
}

/**
 * Wraps a parameter extractor to enforce Date conversion.
 *
 * @param extractor - The extractor to wrap.
 * @returns The extractor with Date conversion.
 * @example asDate(cookieValue('lastLogin'))
 */
export function asDate(extractor: ParameterExtractor): ParameterExtractor {
    return { ...extractor, convertType: { source: String, target: Date } };
}

/**
 * Wraps a parameter extractor to enforce JSON conversion.
 *
 * @param extractor - The extractor to wrap.
 * @returns The extractor with JSON conversion.
 * @example asJson<UserProfile>(sessionStorageValue('profile'))
 */
export function asJson<_T = unknown>(extractor: ParameterExtractor): ParameterExtractor {
    return { ...extractor, convertType: { source: String, target: Object } };
}

/**
 * Wraps a parameter extractor to enforce UUID conversion.
 *
 * @param extractor - The extractor to wrap.
 * @returns The extractor with UUID conversion.
 * @example asUUID(pathValue('userId'))
 */
export function asUUID(extractor: ParameterExtractor): ParameterExtractor {
    return { ...extractor, convertType: { source: String, target: String } };
}

/**
 * Wraps a parameter extractor to enforce array conversion.
 *
 * @param extractor - The extractor to wrap.
 * @returns The extractor with array conversion.
 * @example asArray(queryValue('tags'))
 */
export function asArray(extractor: ParameterExtractor): ParameterExtractor {
    return { ...extractor, convertType: { source: String, target: Array } };
}

/**
 * Wraps a parameter extractor to enforce type-based conversion via ConversionService.
 * @example
 * ```ts
 * withConversion(queryValue('id'), { source: String, target: UUID })
 * ```
 *
 * @param extractor - The extractor to wrap.
 * @param convertType - The source/target conversion pair.
 * @returns The extractor with the conversion applied.
 */
export function withConversion(
    extractor: ParameterExtractor,
    convertType: { source: unknown; target: unknown }
): ParameterExtractor {
    return { ...extractor, convertType };
}
