/**
 * `@socketMapping` — WebSocket route mapping decorator (RFC 6455).
 */
import { FrameworkError, methodAnnotation } from '@ndigo/core';
import { hasRouteMapping, routeMapping, type RouteMappingConfiguration, type RoutePath } from './route-mapping';

/** Metadata key marking a method as a WebSocket endpoint. */
export const SOCKET_MAPPING_KEY = 'route:socket';

/**
 * The socket-endpoint marker handle: `@socketMapping` writes it per method.
 */
const socketMappingSpec = methodAnnotation<true>(SOCKET_MAPPING_KEY, { advised: false });

/**
 * Marks a method as a WebSocket endpoint at the given path.
 *
 * @param route - The path to serve WebSocket connections at, relative to any
 *   class-level mapping, or a full mapping configuration.
 * @returns A method decorator.
 *
 * @example
 * ```ts
 * class ChatController {
 *   @socketMapping('/chat')
 *   handle(socket: Socket) {}
 * }
 * ```
 */
export function socketMapping(route: RoutePath | RouteMappingConfiguration) {
    return function (target: unknown, context: ClassDecoratorContext | ClassMethodDecoratorContext): void {
        if (context.kind !== 'method') {
            throw new FrameworkError('@socketMapping is a method-only decorator.');
        }
        // Per-method marker so isSocketMapping can distinguish the socket
        // endpoint from sibling HTTP methods on the same controller.
        socketMappingSpec(true)(target as Function, context);
        const routeDecorator = routeMapping(route);
        routeDecorator(target, context);
    };
}

/**
 * Whether the given method is a WebSocket endpoint.
 *
 * `@socketMapping` writes a `route:socket:<method>` marker into the shared
 * `Symbol.metadata` record alongside the method's `route:mapping:<name>`
 * entry, so a method is a socket endpoint when both are present.
 *
 * @param target - The class constructor or prototype to inspect.
 * @param propertyKey - The method name.
 * @returns `true` when the method is socket-mapped.
 *
 * @example
 * ```ts
 * if (isSocketMapping(ChatController.prototype, 'handle')) { doSomething(); }
 * ```
 */
export function isSocketMapping(target: unknown, propertyKey: string | symbol): boolean {
    return socketMappingSpec.has(target, propertyKey) && hasRouteMapping(target, propertyKey);
}
