/**
 * Interceptor execution chain for route navigation.
 */
import { RouterInterceptor } from './router-interceptor';
import { Route } from './route';

/**
 * Runs a router's interceptors around one navigation: tracks the current
 * interceptor index so a pre-handle outcome can short-circuit, and drives the
 * post/complete hooks for whichever navigation actually ran.
 *
 * @example
 * ```ts
 * import { PathRoute, RouterExecutionChain } from '@ndigo/router';
 *
 * const chain = new RouterExecutionChain();
 * chain.addInterceptor({ preHandle: (route) => route.path === 'users' });
 *
 * console.log(await chain.applyPreHandle(new PathRoute('/users'))); // true
 * console.log(chain.interceptorIndex); // 0
 * ```
 */
export default class RouterExecutionChain {
    #interceptors: RouterInterceptor[];

    /**
     * Index of the last interceptor whose `preHandle` was invoked. The
     * rejecting interceptor is included: its `afterCompletion` is the cleanup
     * (and redirect) hook for its own rejection, as `commitRoute` documents.
     */
    interceptorIndex: number;

    get [Symbol.toStringTag](): string {
        return 'RouterExecutionChain';
    }

    /** The chain's interceptors, in registration order. */
    get interceptors(): RouterInterceptor[] {
        return this.#interceptors;
    }

    constructor(chain: RouterExecutionChain | RouterInterceptor[] | null = null) {
        this.#interceptors = [];

        if (chain instanceof RouterExecutionChain) {
            // eslint-disable-next-line no-unused-expressions -- guarded dispatch: copy interceptors only when present
            chain && this.addInterceptors(chain.interceptors);
        } else {
            // eslint-disable-next-line no-unused-expressions -- guarded dispatch: copy interceptors only when present
            chain && this.addInterceptors(chain);
        }

        this.interceptorIndex = -1;
    }

    /**
     * Adds one interceptor.
     *
     * @param interceptor - The interceptor to add.
     */
    addInterceptor(interceptor: RouterInterceptor): void {
        if (interceptor) {
            this.#interceptors.push(interceptor);
        }
    }

    /**
     * Adds several interceptors.
     *
     * @param interceptors - The interceptors to add.
     */
    addInterceptors(interceptors: RouterInterceptor[]): void {
        const length = interceptors?.length;
        if (length) {
            for (let index = 0; index < length; index++) {
                this.addInterceptor(interceptors[index]);
            }
        }
    }

    /**
     * Runs `postHandle` in reverse registration order.
     *
     * @param route - The route to process.
     */
    async applyPostHandle(route: Route): Promise<void> {
        const interceptors = this.#interceptors;
        const length = interceptors.length;
        if (length) {
            // If interceptorIndex wasn't set by applyPreHandle, process all interceptors
            if (this.interceptorIndex < 0) {
                this.interceptorIndex = length - 1;
            }
            for (let index = this.interceptorIndex; index >= 0; index--) {
                // eslint-disable-next-line no-await-in-loop -- ordering-sensitive: postHandle must unwind in reverse registration order
                await interceptors[index].postHandle?.(route);
            }
        }
    }

    /**
     * Runs `afterCompletion` in reverse registration order.
     *
     * @param route - The route to process.
     */
    async applyAfterCompletion(route: Route): Promise<void> {
        const interceptors = this.#interceptors;
        const length = interceptors.length;
        if (length) {
            // If interceptorIndex wasn't set by applyPreHandle, process all interceptors
            if (this.interceptorIndex < 0) {
                this.interceptorIndex = length - 1;
            }
            for (let index = this.interceptorIndex; index >= 0; index--) {
                // eslint-disable-next-line no-await-in-loop -- ordering-sensitive: afterCompletion must unwind in reverse registration order
                await interceptors[index].afterCompletion?.(route);
            }
        }
    }

    /**
     * Runs `preHandle` in registration order until one rejects.
     *
     * @param route - The route to process.
     * @returns Whether navigation may proceed.
     */
    async applyPreHandle(route: Route): Promise<boolean> {
        const interceptors = this.#interceptors,
            length = interceptors.length;
        if (length) {
            let index = 0;
            for (; index < length; index++) {
                // Recorded before the call: the rejecting (or throwing)
                // interceptor's own afterCompletion must still run, unwinding
                // in reverse order including it.
                this.interceptorIndex = index;
                // eslint-disable-next-line no-await-in-loop -- sequential dispatch: preHandle short-circuits on false and tracks interceptorIndex
                if ((await interceptors[index].preHandle?.(route)) === false) {
                    return false;
                }
            }
        }
        return true;
    }
}
