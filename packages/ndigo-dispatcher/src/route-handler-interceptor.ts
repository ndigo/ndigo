/**
 * Route-handler interceptor contracts.
 */

import { ModelAndView } from './model-and-view';
import { PathMatcher, AsPathMatcherFilter, Null } from '@ndigo/core';
import { Route } from '@ndigo/router';
import type { InterceptorDenial } from './route-handler-denial';

/**
 * The outcome of a `preHandle` invocation: `true` allows the request,
 * `false` is the default denial, and an explicit {@link InterceptorDenial}
 * carries the finalized status/body/redirect for the platform adapter.
 *
 * @example
 * ```ts
 * const outcome: PreHandleOutcome = true;
 * ```
 */
export type PreHandleOutcome = boolean | InterceptorDenial;

/**
 * Around-handler hooks, run in chain order: `preHandle` before the handler
 * (its outcome may short-circuit the chain), `postHandle` after a successful
 * return, and `completeHandle` once the request is done — including the error
 * path. `transformResult` is an optional phase after `postHandle` that may
 * replace the handler result before rendering. Every hook may be async; the
 * chain awaits each in turn.
 *
 * @example
 * ```ts
 * const interceptor: RouteHandlerInterceptor = {
 *     preHandle: async () => true,
 * };
 * ```
 */
export interface RouteHandlerInterceptor {
    /**
     * Callback after the request completes, including the error path.
     *
     * @param route - The completed route.
     * @param handler - The handler instance, when known.
     * @param error - The error raised during handling, if any.
     */
    completeHandle(route: Route, handler: object | undefined, error: Error): void | Promise<void>;
    /**
     * Callback after the handler returns successfully but before the view renders.
     *
     * @param route - The resolved route.
     * @param handler - The handler instance, when known.
     * @param modelAndView - The handler's result.
     */
    postHandle(route: Route, handler: object | undefined, modelAndView: ModelAndView): void | Promise<void>;
    /**
     * Optional response-transform phase, run after `postHandle` in
     * registration order and before rendering. Receives the raw handler result
     * — a `ModelAndView`, a bare view, a producer view, a `ResponseEntity`, or
     * a plain JSON value — and may return a replacement for rendering
     * (typically a `ModelAndView` wrapping a producer view). Return
     * `undefined` to keep the current result; later hooks see an earlier
     * replacement.
     *
     * @param route - The resolved route.
     * @param handler - The handler instance, when known.
     * @param result - The current handler result.
     * @returns A replacement result, or `undefined` to keep the current one.
     */
    transformResult?(route: Route, handler: object | undefined, result: unknown): unknown | Promise<unknown>;
    /**
     * Callback after the handler is resolved but before it is invoked.
     *
     * @param route - The resolved route.
     * @param handler - The handler instance, when known.
     * @returns `true` to continue, or a denial outcome.
     */
    preHandle(route: Route, handler: object | undefined): PreHandleOutcome | Promise<PreHandleOutcome>;
}

/**
 * Workflow interface that allows for customized handler execution chains.
 * Applications can register any number of existing or custom interceptors
 * for certain groups of handlers, to add common preprocessing behavior
 * without needing to modify each handler implementation.
 *
 * A `RouteHandlerInterceptor` gets called before the appropriate `RouteHandlerAdapter`
 * triggers the execution of the handler itself. This mechanism can be used
 * for a large field of preprocessing aspects, e.g. for authorization checks,
 * or common handler behavior like locale or theme changes. Its main purpose
 * is to allow for factoring out repetitive handler code.
 *
 * @example
 * ```ts
 * import { MappedRouteHandlerInterceptor } from '@ndigo/dispatcher';
 * import { URLGlobPathMatcher } from '@ndigo/core';
 *
 * const inner = {
 *     preHandle: async () => true,
 *     postHandle: async () => {},
 *     completeHandle: async () => {},
 * };
 * const interceptor = new MappedRouteHandlerInterceptor(inner, ['/orders/**']);
 *
 * console.log(interceptor.matches('/orders/42', new URLGlobPathMatcher())); // true
 * console.log(interceptor.interceptor === inner); // true
 * // `/orders/**` does NOT match the root `/orders`: include both `/orders`
 * // and `/orders/**` when the root path should be intercepted too (or use a
 * // prefix helper such as `scopeGuardToPaths` from `@ndigo/management`).
 * ```
 */
export class MappedRouteHandlerInterceptor extends AsPathMatcherFilter(Null) implements RouteHandlerInterceptor {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "MappedRouteHandlerInterceptor".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object MappedRouteHandlerInterceptor]"
     */
    get [Symbol.toStringTag](): string {
        return 'MappedRouteHandlerInterceptor';
    }

    #interceptor: RouteHandlerInterceptor;

    /** The matcher used to filter requests by path. */
    pathMatcher!: PathMatcher;

    /** The wrapped interceptor. */
    get interceptor(): RouteHandlerInterceptor {
        return this.#interceptor;
    }

    constructor(interceptor: RouteHandlerInterceptor, includePatterns: string[], excludePatterns?: string[]) {
        super();
        this.#interceptor = interceptor;
        this.setExcludePatterns(excludePatterns ?? []);
        this.setIncludePatterns(includePatterns);
    }

    /**
     * Delegates the completion callback to the wrapped interceptor.
     *
     * @param route - The completed route.
     * @param handler - The handler instance, when known.
     * @param error - The error raised during handling, if any.
     * @returns A promise that resolves when the wrapped callback completes.
     */
    async completeHandle(route: Route, handler: object | undefined, error: Error | null = null): Promise<void> {
        await this.#interceptor.completeHandle(route, handler, error as Error);
    }

    /**
     * Delegates the post-handle callback to the wrapped interceptor.
     *
     * @param route - The resolved route.
     * @param handler - The handler instance, when known.
     * @param modelAndView - The handler's result.
     * @returns A promise that resolves when the wrapped callback completes.
     */
    async postHandle(route: Route, handler: object | undefined, modelAndView: ModelAndView): Promise<void> {
        await this.#interceptor.postHandle(route, handler, modelAndView);
    }

    /**
     * Delegates the optional result-transform hook to the wrapped interceptor.
     *
     * @param route - The resolved route.
     * @param handler - The handler instance, when known.
     * @param result - The current handler result.
     * @returns The wrapped hook's replacement, or `undefined` to keep the current result.
     */
    async transformResult(route: Route, handler: object | undefined, result: unknown): Promise<unknown> {
        return this.#interceptor.transformResult?.(route, handler, result);
    }

    /**
     * Delegates the pre-handle callback to the wrapped interceptor.
     *
     * @param route - The resolved route.
     * @param handler - The handler instance, when known.
     * @returns The wrapped interceptor's outcome.
     */
    async preHandle(route: Route, handler: object | undefined): Promise<PreHandleOutcome> {
        // Include/exclude filtering happens when the execution chain is built
        // (`AbstractHandlerMapping._getHandlerExecutionChain` calls `matches`
        // with the mapping's path matcher and unwraps this decorator), so the
        // decorator itself always delegates. A guard here was dead — and wrong:
        // `route.path` was matched against itself as a glob.
        return await this.#interceptor.preHandle(route, handler);
    }
}
