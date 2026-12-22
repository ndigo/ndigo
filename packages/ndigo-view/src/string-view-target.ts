/**
 * String-collecting view target.
 */
import type { Route } from '@ndigo/router';
import type { ViewTarget } from './view-target';

/**
 * A {@link ViewTarget} that accumulates rendered string output.
 *
 * Use it to render a fragment view (an island marker, an EJS fragment, any
 * view that commits HTML) to a string without a DOM. Commits append in order;
 * {@link StringViewTarget.clear} resets the buffer. Non-string output (a DOM
 * element from an element-producing view) is a programming error here and
 * throws rather than stringifying to `[object Object]`.
 *
 * @example
 * ```ts
 * import { IslandView, StringViewTarget } from '@ndigo/view';
 * import { PathRoute } from '@ndigo/router';
 *
 * const target = new StringViewTarget();
 * await new IslandView('todo-app').render({ items: [] }, new PathRoute('/'), target);
 *
 * console.log(target.value); // '<todo-app data-ndigo-island …></todo-app>'
 * console.log(String(target)); // same
 * ```
 */
export class StringViewTarget implements ViewTarget {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "StringViewTarget".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object StringViewTarget]"
     */
    get [Symbol.toStringTag](): string {
        return 'StringViewTarget';
    }

    #chunks: string[] = [];

    /**
     * The accumulated output.
     */
    get value(): string {
        return this.#chunks.join('');
    }

    /**
     * Prepares the target for a render (there is no container to clear).
     *
     * @param _route - The route being rendered.
     */
    prepare(_route: Route): void {}

    /**
     * Appends one rendered chunk.
     *
     * @param output - The rendered string output.
     * @param _model - The data model used for the render.
     * @param _route - The route that was rendered.
     * @throws When the output is not a string (this target cannot represent it).
     */
    commit(output: unknown, _model: unknown, _route: Route): void {
        if (typeof output !== 'string') {
            throw new TypeError(`StringViewTarget captures string output only, received ${typeof output}`);
        }
        this.#chunks.push(output);
    }

    /**
     * Clears the accumulated output.
     */
    clear(): void {
        this.#chunks.length = 0;
    }

    /**
     * The accumulated output as a string.
     *
     * @returns The same value as {@link StringViewTarget.value}.
     */
    toString(): string {
        return this.value;
    }
}
