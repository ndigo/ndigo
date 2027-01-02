/**
 * `@stompMapping` — STOMP-over-WebSocket route decorator.
 *
 * A `@stompMapping` method is a `@socketMapping` endpoint whose
 * connections speak the STOMP 1.2 protocol (destinations, subscriptions,
 * frames). The decorator writes both the socket marker and a
 * `route:stomp:<method>` marker; the Node adapter consults the marker to
 * negotiate the `v12.stomp` / `v11.stomp` / `v10.stomp` WebSocket
 * subprotocol during the upgrade handshake.
 */
import { FrameworkError, methodAnnotation } from '@ndigo/core';
import { socketMapping } from './socket-mapping';
import type { RouteMappingConfiguration, RoutePath } from './route-mapping';

/** Metadata key marking a method as a STOMP endpoint. */
export const STOMP_MAPPING_KEY = 'route:stomp';

/**
 * The STOMP-endpoint marker handle: `@stompMapping` writes it per method.
 */
const stompMappingSpec = methodAnnotation<true>(STOMP_MAPPING_KEY, { advised: false });

/**
 * Marks a method as a STOMP endpoint at the given path.
 *
 * Implies `@socketMapping` (the connection is a WebSocket); handlers
 * receive a `SocketSession` and typically hand it to a `STOMPBroker`
 * (e.g. `await broker.handleSocket(session)`).
 *
 * @param route - The path to serve STOMP connections at, relative to any
 *   class-level mapping, or a full mapping configuration.
 * @returns A method decorator.
 *
 * @example
 * ```ts
 * class ChatController {
 *   @stompMapping('/stomp')
 *   handle(session: SocketSession) {}
 * }
 * ```
 */
export function stompMapping(route: RoutePath | RouteMappingConfiguration) {
    return function (target: unknown, context: ClassDecoratorContext | ClassMethodDecoratorContext): void {
        if (context.kind !== 'method') {
            throw new FrameworkError('@stompMapping is a method-only decorator.');
        }
        stompMappingSpec(true)(target as Function, context);
        // A STOMP endpoint is also a socket endpoint: the upgrade/dispatch
        // path must recognize and dispatch it.
        socketMapping(route)(target, context);
    };
}

/**
 * Whether the given method is a STOMP endpoint.
 *
 * A stomp-marked method always carries the socket markers too (the
 * `stompMapping` decorator delegates to `socketMapping`), so this is the
 * distinguishing probe for protocol negotiation — it should be consulted
 * only for methods that already `isSocketMapping`.
 *
 * @param target - The class constructor or prototype to inspect.
 * @param propertyKey - The method name.
 * @returns `true` when the method is stomp-mapped.
 *
 * @example
 * ```ts
 * if (isStompMapping(ChatController.prototype, 'handle')) { doSomething(); }
 * ```
 */
export function isStompMapping(target: unknown, propertyKey: string | symbol): boolean {
    return stompMappingSpec.has(target, propertyKey);
}
