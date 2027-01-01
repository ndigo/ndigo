/**
 * Interceptor execution chain for route handlers.
 */

import { RouteHandlerInterceptor } from './route-handler-interceptor';
import { resolvePreHandleOutcome } from './route-handler-denial';
import { ModelAndView } from './model-and-view';
import { Route } from '@ndigo/router';

/**
 * Executes a handler through a chain of route interceptors.
 *
 * @example
 * ```ts
 * import { RouteHandlerExecutionChain } from '@ndigo/dispatcher';
 *
 * const interceptor = {
 *     preHandle: async () => true,
 *     postHandle: async () => {},
 *     completeHandle: async () => {},
 * };
 * const chain = new RouteHandlerExecutionChain({ name: 'orders' }, [interceptor]);
 *
 * console.log(chain.handler); // { name: 'orders' }
 * console.log(chain.interceptors.length); // 1
 * ```
 */
export default class RouteHandlerExecutionChain {
    /**
     * Interceptors to invoke around handler execution.
     */
    #interceptors!: RouteHandlerInterceptor[];

    /**
     * The resolved handler instance.
     */
    handler: object | undefined;

    /**
     * Index of the last interceptor that completed pre-handle processing.
     */
    interceptorIndex: number;

    get [Symbol.toStringTag](): string {
        return 'HandlerExecutionChain';
    }

    /**
     * Return the configured interceptors in execution order.
     *
     * @returns The interceptor list, or `null` when none were configured.
     */
    get interceptors(): RouteHandlerInterceptor[] {
        return this.#interceptors;
    }

    /**
     * Create a new execution chain for a handler or copy an existing chain.
     *
     * @param handler - A handler instance or an existing execution chain.
     * @param interceptors - Optional interceptors to append to the chain.
     */
    constructor(handler: object | RouteHandlerExecutionChain, interceptors: RouteHandlerInterceptor[] = []) {
        this.#interceptors = [];

        if (handler instanceof RouteHandlerExecutionChain) {
            const chain = handler;
            this.handler = chain.handler;
            // Copy the source chain, then append the caller's list. The
            // argument is always an array (even empty), so testing it for
            // truthiness both discarded the append and was always true.
            this.addInterceptors(chain.interceptors);
            this.addInterceptors(interceptors);
        } else {
            this.handler = handler;
            this.addInterceptors(interceptors);
        }

        this.interceptorIndex = -1;
    }

    /**
     * Add a single interceptor to the chain.
     *
     * @param interceptor - The interceptor to add.
     */
    addInterceptor(interceptor: RouteHandlerInterceptor): void {
        if (interceptor) {
            if (!this.#interceptors) {
                this.#interceptors = [];
            }
            this.#interceptors.push(interceptor);
        }
    }

    /**
     * Add multiple interceptors to the chain.
     *
     * @param interceptors - The interceptors to add.
     */
    addInterceptors(interceptors: RouteHandlerInterceptor[]): void {
        const length = interceptors?.length;
        if (length) {
            for (let index = 0; index < length; index++) {
                this.addInterceptor(interceptors[index]);
            }
        }
    }

    /**
     * Run post-handle callbacks in registration order.
     *
     * @param route - The current route.
     * @param mv - The model and view produced by the handler.
     * @returns A promise that resolves once every interceptor has run.
     */
    async applyPostHandle(route: Route, mv: ModelAndView): Promise<void> {
        const interceptors = this.#interceptors,
            length = interceptors?.length;
        let index = 0;
        if (length) {
            for (; index < length; index++) {
                // oxlint-disable-next-line no-await-in-loop -- postHandle callbacks run in registration order; parallelizing would reorder interceptor side effects.
                await interceptors[index].postHandle(route, this.handler, mv);
            }
        }
    }

    /**
     * Run optional result-transform callbacks in registration order. Each hook
     * receives the current result; returning `undefined` keeps it and any
     * other value replaces it for later hooks and rendering.
     *
     * @param route - The current route.
     * @param result - The handler result to transform.
     * @returns The final result after every transform hook.
     */
    async applyTransformResult(route: Route, result: unknown): Promise<unknown> {
        let current = result;
        const interceptors = this.#interceptors,
            length = interceptors?.length;
        if (length) {
            for (let index = 0; index < length; index++) {
                const interceptor = interceptors[index];
                const transform = interceptor.transformResult;
                if (typeof transform !== 'function') continue;
                // oxlint-disable-next-line no-await-in-loop -- result transforms run in registration order; each sees the previous replacement.
                const replacement = await transform.call(interceptor, route, this.handler, current);
                if (replacement !== undefined) current = replacement;
            }
        }
        return current;
    }

    /**
     * Run pre-handle callbacks until one denies. Denial outcomes (bare
     * `false` or an explicit {@link "route-handler-denial".InterceptorDenial | InterceptorDenial}) are recorded on the
     * route via `resolvePreHandleOutcome`.
     *
     * @param route - The current route.
     * @returns `true` when all interceptors allow processing to continue.
     */
    async applyPreHandle(route: Route): Promise<boolean> {
        const interceptors = this.#interceptors,
            length = interceptors?.length;
        let index = 0;
        if (length) {
            for (; index < length; index++) {
                // oxlint-disable-next-line no-await-in-loop -- preHandle short-circuits on the first denial; each interceptor must see the prior outcome before running.
                const outcome = await interceptors[index].preHandle(route, this.handler);
                if (!resolvePreHandleOutcome(route, outcome)) {
                    return false;
                }
                this.interceptorIndex = index;
            }
        }
        return true;
    }

    /**
     * Run completion callbacks in reverse order.
     *
     * @param route - The current route.
     * @param error - The error that terminated execution, if any.
     * @returns A promise that resolves once every completion callback has run.
     */
    async triggerCompleteHandle(route: Route, error: Error | null = null): Promise<void> {
        const interceptors = this.#interceptors;
        let index = this.interceptorIndex;
        if (interceptors && index >= 0) {
            for (; index >= 0; index--) {
                // oxlint-disable-next-line no-await-in-loop -- completion runs in reverse registration order (LIFO teardown); parallelizing would invert cleanup semantics.
                await interceptors[index].completeHandle(route, this.handler, error as Error);
            }
        }
    }
}
