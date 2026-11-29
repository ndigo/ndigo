/**
 * Public API of `@ndigo/flags` — feature flags: the `FlagEvaluator`
 * SPI (typed, async, never-throw), the property-backed local provider,
 * and the `@whenFeature` gate metadata.
 *
 * @example
 * ```ts
 * import { PropertyFlagProvider, validateFlagKey } from '@ndigo/flags';
 *
 * const values = new Map<string, unknown>([['feature.checkout', true]]);
 * const provider = new PropertyFlagProvider({ getProperty: (key) => values.get(key) });
 *
 * validateFlagKey('checkout', 'example'); // a malformed key throws here
 * const result = await provider.evaluate('checkout', false);
 *
 * console.log(result.value); // true
 * console.log(result.reason); // 'STATIC'
 * ```
 */

export {
    likeFlagEvaluator,
    validateFlagKey,
    type FlagErrorCode,
    type FlagEvaluation,
    type FlagEvaluationContext,
    type FlagEvaluationReason,
    type FlagEvaluator,
    type FlagValue,
} from './flag-evaluator';
export {
    PropertyFlagProvider,
    stableBucket,
    type FlagPropertyReader,
    type PropertyFlagProviderOptions,
} from './property-flag-provider';
export { getWhenFeature, whenFeature, WHEN_FEATURE_KEY } from './when-feature';
export { FLAG_EVALUATOR } from './context-tokens';
