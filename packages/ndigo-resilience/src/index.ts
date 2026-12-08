/**
 * Resilience patterns: circuit breaker, retry, and backoff.
 *
 * Provides circuit breakers, retry helpers, and backoff strategies for
 * fault-tolerant calls.
 *
 * @example
 * ```ts
 * import { fixedBackoff, RetryMethodInterceptor, retry } from '@ndigo/resilience';
 * import { createIntercepted, hasAnnotation } from '@ndigo/advice';
 *
 * class Push {
 *     calls = 0;
 *     @retry({ attempts: 2, backoff: fixedBackoff(0) })
 *     async push(): Promise<string> {
 *         this.calls += 1;
 *         if (this.calls === 1) throw new Error('temporary');
 *         return 'delivered';
 *     }
 * }
 *
 * const service = createIntercepted(Push, [{ when: hasAnnotation(retry), use: new RetryMethodInterceptor() }]);
 * console.log(await service.push()); // 'delivered'
 * ```
 */
export * from './backoff';
export * from './circuit-breaker';
export * from './retry';
