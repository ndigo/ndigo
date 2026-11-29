/**
 * Public API of `@ndigo/flags-openfeature` — the OpenFeature bridge for
 * `@ndigo/flags`: the `FlagEvaluator` over an
 * `@openfeature/server-sdk` client, so vendor providers (flagd, OFREP,
 * LaunchDarkly, …) arrive behind the existing SPI, plus the evaluation
 * telemetry hook. The browser counterpart lives in the `/web` entry.
 *
 * @example
 * ```ts
 * import { InMemoryProvider, OpenFeature } from '@openfeature/server-sdk';
 * import { FeatureFlagTelemetryHook, OpenFeatureFlagEvaluator } from '@ndigo/flags-openfeature';
 *
 * await OpenFeature.setProviderAndWait(
 *     new InMemoryProvider({
 *         'checkout-enabled': { variants: { on: true, off: false }, defaultVariant: 'on', disabled: false },
 *     })
 * );
 * OpenFeature.addHooks(new FeatureFlagTelemetryHook());
 *
 * const evaluator = new OpenFeatureFlagEvaluator();
 * const result = await evaluator.evaluate('checkout-enabled', false);
 *
 * console.log(result.value); // true
 * console.log(result.reason); // 'STATIC'
 * ```
 */

export { OpenFeatureFlagEvaluator, type OpenFeatureFlagEvaluatorOptions } from './openfeature-flag-evaluator';
export { FeatureFlagTelemetryHook } from './feature-flag-telemetry-hook';
