/**
 * Socket dispatch support: authorization-requirement extraction and
 * async-generator pumping.
 */
import { authenticatedSpec, authorizedRoles, authorizedScopesSpec } from '@ndigo/auth-core';
import { getLogger } from '@ndigo/log';

const logger = getLogger('ndigo-platform-node:node-http-server-adapter');

/** Race sentinel: the session closed before the generator produced its next value. */
const CLOSED = Symbol('socket-closed');

/**
 * Reads a socket handler's `@authenticated`/`@authorized` metadata — the
 * same contract `AuthRouteGuard` enforces on HTTP requests, read through
 * the exported annotation handles. Both decorators are class- and
 * method-scoped; the method form writes `${key}:${methodName}` into the
 * class's `Symbol.metadata` record.
 *
 * @param target - The resolved socket handler (controller instance + method name).
 * @returns Whether authentication is required and the roles the principal must hold.
 */
export function socketAuthRequirements(target: { instance: object; method: string }): {
    requiresAuth: boolean;
    requiredRoles: string[];
    requiredScopes: string[];
} {
    const instance = target.instance;
    const method = target.method;
    const classRequiresAuth = authenticatedSpec.has(instance);
    const methodRequiresAuth = authenticatedSpec.has(instance, method);
    const classRoles = authorizedRoles.of(instance) ?? [];
    const methodRoles = authorizedRoles.of(instance, method) ?? [];
    const classScopes = authorizedScopesSpec.of(instance) ?? [];
    const methodScopes = authorizedScopesSpec.of(instance, method) ?? [];
    return {
        requiresAuth: classRequiresAuth || methodRequiresAuth,
        requiredRoles: [...classRoles, ...methodRoles],
        requiredScopes: [...classScopes, ...methodScopes],
    };
}

/**
 * Drain a socket handler's async generator: each yielded value is sent; the
 * loop ends when the generator completes or the connection closes.
 *
 * A push-only handler (one that awaits its own source instead of reading
 * `session.messages`) is stopped on disconnect too: every pull races the
 * session's close signal, and the generator is unwound (`return()`) when it
 * fires, so its `finally` blocks run instead of the pump pulling forever.
 *
 * @param gen - The handler's async-iterable result.
 * @param session - The session to send/poll.
 */
export async function pumpFunction(
    gen: AsyncGenerator<unknown>,
    session: {
        messages: AsyncIterable<unknown>;
        closed: AsyncIterable<number>;
        isClosed: boolean;
        send(data: unknown): void;
        close(code?: number, reason?: string): void;
    }
): Promise<void> {
    const iterator = gen[Symbol.asyncIterator]();
    // One close watcher, consumed once and raced against every pull. The
    // sentinel keeps the race result discriminable from an iterator result.
    const closed = session.closed[Symbol.asyncIterator]()
        .next()
        .then(() => CLOSED);
    try {
        for (;;) {
            const next = iterator.next();
            // The pull can outlive the pump (a push-only handler parked on
            // its source): never leave a later rejection unhandled.
            next.catch(() => {});
            // oxlint-disable-next-line no-await-in-loop -- one pull at a time: the generator's order is the contract
            const outcome = await Promise.race([next, closed]);
            if (typeof outcome === 'symbol') {
                // Fire-and-forget: return() is queued behind a pending pull,
                // so awaiting it could hang on an idle source. The generator's
                // finally still runs at its next suspension point.
                void iterator.return(undefined).catch(() => {});
                return;
            }
            if (outcome.done) {
                return;
            }
            session.send(outcome.value === undefined ? null : outcome.value);
        }
    } catch (error) {
        // A stream-time failure leaves the session with a dead consumer:
        // close it so the registry drops the session and the inbound
        // queue stops accumulating (the per-yield send tolerance above
        // only applies to individual sends, which send() absorbs).
        logger.error('socket generator error:', (error as Error).message);
        session.close(1011, 'handler error');
    }
}

/**
 * Stops the server gracefully: stop accepting new connections, then wait
 * up to `shutdownTimeoutMs` for in-flight requests to drain before
 * destroying remaining sockets.
 *
 * @returns A promise that resolves once closed.
 */
