/**
 * `@traced` annotation and trace metadata readers.
 *
 * The decorator declares the span name on the class; the span itself is
 * opened by `TracedMethodInterceptor` (see `interceptor.ts`).
 */
import '@tsmetadata/polyfill';
import { tracedSpan, type TracedSpanConfig, type TracedSpanSpec } from './interceptor';

/**
 * Retrieves the span declaration for a traced method.
 *
 * Walks the class hierarchy, so an inherited declaration resolves.
 *
 * @param target - The target object, its prototype, or the class.
 * @param propertyKey - The method name.
 * @returns The span name (or config), or `undefined` when the method is not traced.
 *
 * @example
 * ```ts
 * getTraced(instance, 'load'); // 'catalog.load'
 * ```
 */
export function getTraced(target: object, propertyKey: string | symbol): TracedSpanSpec | undefined {
    return tracedSpan.of(target, propertyKey);
}

/**
 * Whether a method carries a `@traced` declaration.
 *
 * @param target - The target object, its prototype, or the class.
 * @param propertyKey - The method name.
 * @returns `true` when the method is traced.
 *
 * @example
 * ```ts
 * hasTraced();
 * ```
 */
export function hasTraced(target: object, propertyKey: string | symbol): boolean {
    return tracedSpan.has(target, propertyKey);
}

/**
 * Declares that a method runs inside an OpenTelemetry span.
 *
 * Records the span name (the method name when omitted) and optional
 * per-call attributes, and returns the method unchanged. A decorated method
 * is inert on its own: `new Service().run()` runs unspanned until the
 * instance is advised, through `interceptMethods` or the container's
 * `interception(...)` processor.
 *
 * @param nameOrTarget - The span name, a config object, or the method when used bare.
 * @param maybeContext - The decorator context supplied by the compiler.
 * @returns A method decorator, or the method unchanged.
 * @throws When applied to anything other than a method.
 *
 * @example
 * ```ts
 * class CatalogService {
 *     @traced()
 *     load(id: string): Promise<unknown> {}
 *
 *     @traced('catalog.search')
 *     search(term: string): unknown {}
 *
 *     @traced({ attributes: ({ args }) => ({ 'catalog.id': String(args[0]) }) })
 *     find(id: string): unknown {}
 * }
 * ```
 */
export function traced(
    nameOrTarget?: string | TracedSpanConfig | Function,
    maybeContext?: ClassMethodDecoratorContext
    // The dual form (@traced bare applies directly; @traced(...) returns a
    // replacement decorator) has no single precise type: TS requires the bare
    // form's return to be `void | Method`, and the factory form's result to be
    // the decorator — only `any` satisfies both call shapes.
    // oxlint-disable-next-line no-explicit-any -- untypeable dual-form decorator
): any {
    const declare = (spec?: TracedSpanSpec) =>
        function <M extends Function>(target: M, context: ClassMethodDecoratorContext): M {
            if (context.kind !== 'method') {
                throw new TypeError('@traced can only be applied to methods');
            }
            // A bare name records the method name (the historical shape); a
            // config object keeps its own name when given.
            const resolved: TracedSpanSpec =
                spec === undefined
                    ? String(context.name)
                    : typeof spec === 'string'
                      ? spec
                      : { ...spec, name: spec.name ?? String(context.name) };
            return tracedSpan(resolved)(target, context);
        };

    if (typeof nameOrTarget === 'string') {
        return declare(nameOrTarget);
    }

    if (typeof nameOrTarget === 'object' && nameOrTarget !== null && !('kind' in nameOrTarget)) {
        return declare(nameOrTarget as TracedSpanConfig);
    }

    if (typeof maybeContext === 'object' && maybeContext !== null) {
        return declare()(nameOrTarget as Function, maybeContext);
    }

    return declare();
}
