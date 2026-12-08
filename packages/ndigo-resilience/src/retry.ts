/**
 * Retry policy, interceptor, and `@retry` annotation.
 */
import { methodAnnotation } from '@ndigo/core';
import { AdviceOrder, type MethodDescriptor, type MethodInvocation, type MethodInterceptor } from '@ndigo/advice';
import { delay } from '@ndigo/util';
import { CircuitOpenError } from './circuit-breaker';
import { fixedBackoff, type BackoffPolicy } from './backoff';

/**
 * Total call attempts per invocation when `@retry` omits `attempts`
 * the first attempt plus two retries.
 */
export const DEFAULT_RETRY_ATTEMPTS = 3;

/**
 * `@retry` annotation key: methods carrying a {@link RetrySpec} are retried
 * by a registered {@link RetryMethodInterceptor}.
 *
 * The advice is async: through a woven proxy a `@retry`-advised **sync**
 * method returns a Promise even though its declared type is not (the
 * annotation is invisible to the type system). Prefer advising
 * Promise-returning methods.
 *
 * @example
 * ```ts
 * class PushAPI {
 *     @retry({ attempts: 3, backoff: exponentialBackoff({ initialMs: 100 }) })
 *     push(payload: PushPayload): Promise<void> {}
 * }
 * ```
 */
export const retry = methodAnnotation<RetrySpec>('resilience:retry');

/**
 * Retry policy for one method. **Idempotency is the caller's contract**
 * retrying re-invokes the join point, so a non-idempotent call
 * must constrain {@link RetrySpec.retryable}.
 *
 * @example
 * ```ts
 * const value = {} as RetrySpec;
 * ```
 */
export interface RetrySpec {
    /**
     * Total call attempts, first attempt included. Defaults to
     * {@link DEFAULT_RETRY_ATTEMPTS}. Must be a positive integer —
     * invalid values fail loudly at weave time.
     */
    attempts?: number;
    /**
     * Delay before each retry attempt (1-based attempt number). Defaults to
     * no delay (`fixedBackoff(0)`).
     */
    backoff?: BackoffPolicy;
    /**
     * Which errors are worth retrying. Defaults to every error except
     * {@link CircuitOpenError} — failing fast must not be beaten by retry
     * backoff, so an open circuit is never retried by default.
     */
    retryable?: (error: unknown) => boolean;
}

/**
 * Default {@link RetrySpec.retryable}: retry every thrown error except
 * {@link CircuitOpenError}. A retry loop over an open circuit would hammer
 * the fail-fast boundary with backoff delays shorter than `resetMs`.
 */
const retryableDefault = (error: unknown): boolean => !(error instanceof CircuitOpenError);

/**
 * Rejects invalid {@link RetrySpec.attempts} values at weave time (and on
 * hand-built chains) instead of clamping them: `attempts: 0` silently doing
 * one attempt would hide a configuration error.
 */
function validateRetrySpec(spec: RetrySpec): void {
    const { attempts } = spec;
    if (attempts !== undefined && (typeof attempts !== 'number' || !Number.isInteger(attempts) || attempts < 1)) {
        throw new TypeError(`@retry attempts must be a positive integer — got ${String(attempts)}`);
    }
}

/**
 * Around-advice that re-invokes `next()` after a failure. This interceptor
 * awaits `next()` — its result is only final after the whole inner chain —
 * so the value it returns is always a settled value (or a rejection).
 *
 * Because `invoke` is async, a woven **sync** method advised by this
 * interceptor returns a Promise through the proxy (see {@link retry}).
 *
 * @see {@link retry} for the retry semantics and idempotency contract.
 *
 * @example
 * ```ts
 * import { RetryMethodInterceptor, retry } from '@ndigo/resilience';
 * import { createIntercepted, hasAnnotation } from '@ndigo/advice';
 *
 * class Push {
 *     calls = 0;
 *     @retry({ attempts: 3 })
 *     async push(): Promise<string> {
 *         this.calls += 1;
 *         if (this.calls < 3) throw new Error('temporary');
 *         return 'delivered';
 *     }
 * }
 *
 * const push = createIntercepted(Push, [{ when: hasAnnotation(retry), use: new RetryMethodInterceptor() }]);
 * console.log(await push.push()); // 'delivered' — two failures, then success
 * ```
 */
export class RetryMethodInterceptor implements MethodInterceptor {
    /**
     * The resilience band: retry re-runs the inner chain, so it wraps the
     * transaction boundary rather than sitting inside it.
     */
    readonly order = AdviceOrder.Resilience;

    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "RetryMethodInterceptor".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object RetryMethodInterceptor]"
     */
    get [Symbol.toStringTag](): string {
        return 'RetryMethodInterceptor';
    }

    /**
     * Rejects an invalid `@retry` spec while the plan is compiled, so a bad
     * annotation fails at startup rather than on the first call.
     *
     * @param method - The method descriptor the interceptor was matched against.
     * @throws When the annotation carries an invalid spec.
     */
    validate(method: MethodDescriptor): void {
        const spec = method.annotation(retry);
        if (spec !== undefined) {
            validateRetrySpec(spec);
        }
    }

    /**
     * Re-invokes the inner chain until it succeeds, the attempts run out, or
     * the error is not retryable.
     *
     * @param invocation - The woven method invocation.
     * @param next - Continues the inner interceptor chain.
     * @returns The settled call result.
     */
    async invoke(invocation: MethodInvocation, next: () => unknown): Promise<unknown> {
        const spec = invocation.annotation(retry);
        if (spec === undefined) {
            // A rule's matcher gates the chain; keep hand-built chains safe.
            return next();
        }
        validateRetrySpec(spec);

        const attempts = spec.attempts ?? DEFAULT_RETRY_ATTEMPTS;
        const backoff = spec.backoff ?? fixedBackoff(0);
        const retryable = spec.retryable ?? retryableDefault;

        for (let attempt = 1; attempt <= attempts; attempt += 1) {
            try {
                // eslint-disable-next-line no-await-in-loop -- retries are inherently sequential; the next attempt may only run after this one failed.
                return await next();
            } catch (error) {
                if (attempt >= attempts || !retryable(error)) {
                    throw error;
                }
                // eslint-disable-next-line no-await-in-loop -- the backoff delay precedes the next sequential attempt.
                await delay(backoff.delay(attempt));
            }
        }
    }
}
