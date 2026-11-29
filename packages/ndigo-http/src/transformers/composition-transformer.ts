/**
 * Composes HTTP transformers.
 */
import { HTTPTransformer, TransformContext } from './http-transformer';

/**
 * Composes a sequence of body transforms into a single transformer.
 *
 * @example
 * ```ts
 * import { CompositionTransformer, type TransformContext } from '@ndigo/http';
 *
 * const context: TransformContext = { url: '/prices', headers: new Headers(), mediaType: null, direction: 'response' };
 * const transformer = new CompositionTransformer<number, number>([
 *     (value) => Number(value) + 1,
 *     (value) => Number(value) * 2,
 * ]);
 *
 * console.log(transformer.transform(3, context)); // 8
 * ```
 */
export class CompositionTransformer<TInput = unknown, TOutput = unknown> implements HTTPTransformer<TInput, TOutput> {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "CompositionTransformer".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object CompositionTransformer]"
     */
    get [Symbol.toStringTag](): string {
        return 'CompositionTransformer';
    }

    readonly #pipeline: (input: TInput) => TOutput;
    readonly #condition?: (body: TInput, context: TransformContext) => boolean;

    /**
     * Creates a composed transformer.
     *
     * @param transforms - The transform pipeline to execute in order.
     * @param condition - Optional predicate that controls whether the pipeline runs.
     */
    constructor(
        transforms: Array<(value: unknown) => unknown>,
        condition?: (body: TInput, context: TransformContext) => boolean
    ) {
        const _pipe =
            (...fns: Array<(v: unknown) => unknown>) =>
            (x: unknown): unknown =>
                fns.reduce((v, f) => f(v), x);

        this.#pipeline = _pipe(...transforms) as (input: TInput) => TOutput;
        this.#condition = condition;
    }

    /**
     * Tests whether the pipeline should run for the current body.
     *
     * @param body - The body to inspect.
     * @param context - The current transform context.
     * @returns `true` when the pipeline should execute.
     */
    canTransform(body: TInput, context: TransformContext): boolean {
        return this.#condition ? this.#condition(body, context) : true;
    }

    /**
     * Applies the composed transform pipeline.
     *
     * @param body - The body to transform.
     * @param context - The current transform context.
     * @returns The transformed body.
     */
    transform(body: TInput, context: TransformContext): TOutput {
        return this.#pipeline(body);
    }
}
