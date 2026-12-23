/**
 * Last-resort error resolver for the Node pipeline: any error that no other.
 */
import { likeClientProblem } from '@ndigo/core';
import { AbstractRouteErrorResolver, ModelAndView } from '@ndigo/dispatcher';
import { Route } from '@ndigo/router';
import { ProblemTypes, ResponseStatus, ResponseStatuses } from '@ndigo/http';
import { problemEntity } from './problem-details';

/**
 * A thrown value that carries a renderable problem status, whatever its
 * disposition. Unlike `likeClientProblem`, a server-classified error (an
 * upstream 503) qualifies too.
 */
function likeProblemCarrier(value: unknown): value is {
    problemStatus: { code: number; text?: string };
    problemType?: string | null;
    message: string;
} {
    if (value === null || typeof value !== 'object') {
        return false;
    }
    const candidate = value as {
        problemStatus?: { code?: unknown; text?: unknown } | null;
        problemType?: unknown;
        message?: unknown;
    };
    return (
        candidate.problemStatus !== null &&
        typeof candidate.problemStatus === 'object' &&
        typeof candidate.problemStatus.code === 'number' &&
        typeof candidate.message === 'string'
    );
}

/**
 * A {@link AbstractRouteErrorResolver} that always resolves — the final link in the
 * Node error chain. Renders a client-classified error at its own status;
 * everything else becomes a 500 problem document.
 *
 * @example
 * ```ts
 * import { isResponseEntity, NodeLastResortErrorResolver } from '@ndigo/platform-node';
 * import { PathRoute } from '@ndigo/router';
 *
 * const resolver = new NodeLastResortErrorResolver();
 * const result = resolver.resolveError(new PathRoute('/orders/42'), null, new Error('boom'));
 *
 * console.log(isResponseEntity(result) ? result.status.code : 'not an entity'); // 500
 * ```
 */
export class NodeLastResortErrorResolver extends AbstractRouteErrorResolver {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "NodeLastResortErrorResolver".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object NodeLastResortErrorResolver]"
     */
    get [Symbol.toStringTag](): string {
        return 'NodeLastResortErrorResolver';
    }

    /**
     * Renders a client-classified error at its own status, or maps anything
     * else to a 500 problem document.
     *
     * @param route - The failed route (used for `instance`).
     * @param handler - The handler that was executing.
     * @param error - The unhandled error (detail is never returned for 500s).
     * @returns The problem-document response entity.
     */
    protected _resolveError(route: Route, handler: object | null, error: Error): ModelAndView | null {
        if (likeClientProblem(error)) {
            // A client error carries its rendering contract: render its own
            // status instead of collapsing it into the 500 fallback.
            const status =
                ResponseStatus.for(error.problemStatus.code) ??
                new ResponseStatus(error.problemStatus.code, error.problemStatus.text ?? 'Error');
            const entity = problemEntity(status, {
                type: error.problemType,
                ...(error.problemStatus.text === undefined ? {} : { title: error.problemStatus.text }),
                status: error.problemStatus.code,
                detail: error.message,
                instance: route.path,
            });
            // The source type is wider than this consumer's contract; the assertion is confined to this boundary.
            return entity as unknown as ModelAndView;
        }

        // A server-classified error that still carries a problem status
        // renders that status (an upstream 503 is the server's fault, not a
        // reason to collapse to 500). The detail is omitted on this path: a
        // server-side message can leak internals, unlike a client problem.
        if (likeProblemCarrier(error)) {
            const status =
                ResponseStatus.for(error.problemStatus.code) ??
                new ResponseStatus(error.problemStatus.code, error.problemStatus.text ?? 'Error');
            const entity = problemEntity(status, {
                type: typeof error.problemType === 'string' ? error.problemType : ProblemTypes.internalError,
                ...(error.problemStatus.text === undefined ? {} : { title: error.problemStatus.text }),
                status: error.problemStatus.code,
                instance: route.path,
            });
            // The source type is wider than this consumer's contract; the assertion is confined to this boundary.
            return entity as unknown as ModelAndView;
        }

        const entity = problemEntity(ResponseStatuses.INTERNAL_SERVER_ERROR, {
            type: ProblemTypes.internalError,
            title: 'Internal Server Error',
            status: 500,
            instance: route.path,
        });
        // The source type is wider than this consumer's contract; the assertion is confined to this boundary.
        return entity as unknown as ModelAndView;
    }
}
