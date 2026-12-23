/**
 * `@traced` execution: the span-name annotation and the interceptor that
 * opens the span.
 *
 * The decorator (see `annotations.ts`) only declares the name. A decorated
 * method stays inert until something advises it — `interceptMethods` by hand,
 * or `interception(...)` in the container.
 */
import '@tsmetadata/polyfill';
import { methodAnnotation, type MethodAnnotationKey } from '@ndigo/core';
import { AdviceOrder, type MethodInterceptor, type MethodInvocation } from '@ndigo/advice';
import { SpanStatusCode, trace } from '@opentelemetry/api';
import type { AttributeValue, Tracer } from '@opentelemetry/api';

/**
 * Attributes for a traced span: a static map or a function of the call.
 */
export type TracedSpanAttributes =
    | Record<string, AttributeValue>
    | ((invocation: MethodInvocation) => Record<string, AttributeValue>);

/**
 * A `@traced` declaration: the span name and/or attributes derived per call.
 */
export interface TracedSpanConfig {
    /** The span name; the method name when omitted. */
    name?: string;
    /** Static attributes, or a function deriving them from the invocation. */
    attributes?: TracedSpanAttributes;
}

/** What `@traced` records: a bare span name or a config object. */
export type TracedSpanSpec = string | TracedSpanConfig;

/**
 * `@traced` annotation key: the OpenTelemetry span name recorded for a
 * method. Pass it to `hasAnnotation(...)` to select traced methods.
 *
 * @example
 * ```ts
 * rules.add({ when: hasAnnotation(tracedSpan), use: new TracedMethodInterceptor() });
 * ```
 */
export const tracedSpan: MethodAnnotationKey<TracedSpanSpec> = methodAnnotation<TracedSpanSpec>('telemetry:traced');

let tracedTracer: Tracer | undefined;

/**
 * The tracer every `@traced` method reports to.
 *
 * Resolved lazily because the decorator runs at class-definition time, which
 * is typically before an SDK registers a global provider.
 *
 * @returns The shared tracer.
 *
 * @example
 * ```ts
 * getTracedTracer();
 * ```
 */
export function getTracedTracer(): Tracer {
    return (tracedTracer ??= trace.getTracer('@ndigo/telemetry'));
}

/**
 * Opens a span around every `@traced` call.
 *
 * The interceptor stays synchronous: it returns the method's own result and
 * only unwraps a returned promise to end the span once it settles. Marking it
 * `async` would make every advised method return a promise, which the type
 * system cannot see.
 *
 * @example
 * ```ts
 * import { TracedMethodInterceptor, traced, tracedSpan } from '@ndigo/telemetry';
 * import { hasAnnotation, interceptMethods } from '@ndigo/advice';
 *
 * class OrderService {
 *     @traced('orders.place')
 *     place(): string {
 *         return 'order-1';
 *     }
 * }
 *
 * const service = interceptMethods(new OrderService(), [
 *     { when: hasAnnotation(tracedSpan), use: new TracedMethodInterceptor() },
 * ]);
 * console.log(service.place()); // 'order-1'
 * ```
 */
export class TracedMethodInterceptor implements MethodInterceptor {
    /**
     * The observability band: a span must see a retry and its failures as one
     * call, not be re-run per attempt.
     */
    readonly order = AdviceOrder.Observability;

    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * @returns The string "TracedMethodInterceptor".
     */
    get [Symbol.toStringTag](): string {
        return 'TracedMethodInterceptor';
    }

    /**
     * Opens a span named by the method's annotation, records the outcome, and
     * returns the call's result unchanged.
     *
     * @param invocation - The advised call.
     * @param next - Continues the inner chain and runs the method.
     * @returns The call result.
     */
    invoke(invocation: MethodInvocation, next: () => unknown): unknown {
        const spec = invocation.annotation(tracedSpan);
        const spanName = typeof spec === 'string' ? spec : (spec?.name ?? String(invocation.methodName));
        const attributes =
            typeof spec === 'object' && spec !== null
                ? typeof spec.attributes === 'function'
                    ? spec.attributes(invocation)
                    : spec.attributes
                : undefined;

        return getTracedTracer().startActiveSpan(spanName, (span) => {
            if (attributes !== undefined) {
                span.setAttributes(attributes);
            }
            try {
                const result = next();

                // The source type is wider than this consumer's contract; the
                // assertion is confined to this boundary.
                if (result && typeof (result as unknown as PromiseLike<unknown>).then === 'function') {
                    // The source type is wider than this consumer's contract;
                    // the assertion is confined to this boundary.
                    return (result as unknown as Promise<unknown>)
                        .then((value) => {
                            span.setStatus({ code: SpanStatusCode.OK });
                            span.end();
                            return value;
                        })
                        .catch((error) => {
                            span.recordException(error as Error);
                            span.setStatus({ code: SpanStatusCode.ERROR });
                            span.end();
                            throw error;
                        });
                }

                span.setStatus({ code: SpanStatusCode.OK });
                span.end();
                return result;
            } catch (error) {
                span.recordException(error as Error);
                span.setStatus({ code: SpanStatusCode.ERROR });
                span.end();
                throw error;
            }
        });
    }
}
