/**
 * Declarative service-client decorators.
 */
import { HTTPMethod } from '@ndigo/http';
import { annotationHandle, classAnnotation, writeMetadata } from '@ndigo/core';
import { z } from 'zod';

/** Metadata key under which `@service` writes its config. */
export const SERVICE_METADATA_KEY = 'service:client';

/** Metadata key (prefix) under which `@*Call` writes per-method call config. */
export const SERVICE_CALL_METADATA_KEY = 'service:call';

/**
 * The service handles. `service:call` accumulates a per-method map (one
 * `@*Call` per method, stacked onto one record), so it has no decorator
 * factory; the `@*Call` decorators merge copy-on-write.
 */
const serviceSpec = classAnnotation<ServiceClientConfig>(SERVICE_METADATA_KEY, { advised: false }),
    serviceCallsSpec = annotationHandle<Record<string, ServiceCallConfig>>(SERVICE_CALL_METADATA_KEY, {
        advised: false,
    });

/**
 * Configuration for a `@service`-decorated client.
 *
 * @example
 * ```ts
 * const config: ServiceClientConfig = { name: 'UserService', baseUrl: '/api' };
 * ```
 */
export interface ServiceClientConfig {
    /** The service name — the registry token / correlation tag. */
    name: string;
    /** Base URL all calls resolve against. */
    baseUrl: string;
    /** Optional timeout in ms applied to every call. */
    timeoutMs?: number;
    /** Optional default headers applied to every call. */
    headers?: Record<string, string>;
}

/**
 * Configuration for a `@*Call`-decorated method.
 *
 * @example
 * ```ts
 * const config: ServiceCallConfig = { path: '/users/{id}', method: 'GET' };
 * ```
 */
export interface ServiceCallConfig {
    /** HTTP method for the call. */
    method: HTTPMethod;
    /** Path template relative to the service base URL; `:param` slots are filled from method args. */
    path: string;
    /**
     * Optional Zod schema validating the JSON response body. When set, the
     * parsed body is validated and the typed data is returned; the raw
     * `Response` is returned when omitted.
     */
    responseSchema?: z.ZodType;
    /**
     * Declares a streaming (SSE) call: the method returns an
     * `AsyncIterable` of parsed Server-Sent Events instead of a single
     * response, with `Accept: text/event-stream` sent on the request. When
     * combined with `responseSchema`, each event's `data` payload is
     * validated and the typed value is yielded.
     */
    stream?: boolean;
}

/**
 * Reads the service config recorded by `@service`.
 *
 * @param target - The decorated class/interface constructor.
 * @returns The service configuration, or `undefined` when not decorated.
 *
 * @example
 * ```ts
 * const config = getServiceConfig(AccountsApi); // { name: 'accounts', baseUrl: '…' }
 * ```
 */
export function getServiceConfig(target: object): ServiceClientConfig | undefined {
    return serviceSpec.of(target);
}

/**
 * Reads the call configs recorded by `@*Call`.
 *
 * @param target - The decorated class/interface constructor.
 * @returns A map of method name → call config, or an empty record.
 *
 * @example
 * ```ts
 * const calls = getServiceCalls(AccountsApi);
 * // { getUser: { method: 'GET', path: '/users/:id' }, … }
 * ```
 */
export function getServiceCalls(target: object): Record<string, ServiceCallConfig> {
    return serviceCallsSpec.of(target) ?? {};
}

/**
 * `@service(name, config)` — class decorator declaring a named service client.
 *
 * @example
 * ```ts
 * @service('accounts', { baseUrl: 'https://api.example.com' })
 * class AccountsAPI {
 *     @getCall('/{id}') getById(id: number) { return undefined as unknown; }
 * }
 * ```
 *
 * @param name - The service name (registry token / correlation tag).
 * @param config - Service configuration (base URL, timeouts, headers).
 * @returns A class decorator.
 */
export function service(name: string, config: Omit<ServiceClientConfig, 'name'>) {
    return function <T extends new (...args: unknown[]) => unknown>(target: T, context: ClassDecoratorContext<T>): T {
        if (context.kind !== 'class') {
            throw new TypeError(
                `@service('${name}') can only be applied to a class — received '${context.kind}'. ` +
                    `Use @service on the client class and @getCall/@postCall (etc.) on its methods.`
            );
        }
        serviceSpec({ name, ...config })(target, context);
        return target;
    };
}

/**
 * Factory for the `@*Call` method decorators.
 *
 * @param method - The HTTP method this call uses.
 * @returns A method decorator factory.
 */
function callDecorator(method: HTTPMethod) {
    return function (path: string, config?: Omit<ServiceCallConfig, 'method' | 'path'>) {
        return function (_target: unknown, context: ClassMethodDecoratorContext): void {
            if (context.kind !== 'method') {
                throw new TypeError(
                    `@${method.toLowerCase()}Call('${path}') can only be applied to a method — received '${context.kind}'. ` +
                        `Use @service on the class and @getCall/@postCall (etc.) on its methods.`
                );
            }
            // Copy-on-write merge: the previous record is never mutated, so a
            // subclass inheriting calls keeps the parent's map intact.
            const calls =
                (context.metadata[serviceCallsSpec.key] as Record<string, ServiceCallConfig> | undefined) ?? {};
            writeMetadata(context.metadata, serviceCallsSpec.key, {
                ...calls,
                [String(context.name)]: { method, path, ...config } satisfies ServiceCallConfig,
            });
        };
    };
}

/**
 * Declares a GET service call.
 *
 * @param path - Path template relative to the service base URL (`:id` slots filled from args).
 * @param config - Optional call config (response Zod schema).
 */
export const getCall = callDecorator('GET');

/**
 * Declares a POST service call.
 *
 * @param path - Path template relative to the service base URL.
 * @param config - Optional call config (response Zod schema).
 */
export const postCall = callDecorator('POST');

/**
 * Declares a PUT service call.
 *
 * @param path - Path template relative to the service base URL.
 * @param config - Optional call config (response Zod schema).
 *
 * @example
 * ```ts
 * class Example {
 *     @putCall('/items/:id')
 *     updateItem(id: number, body: Item): Promise<Item> { return undefined as never; }
 * }
 * ```
 */
export const putCall = callDecorator('PUT');

/**
 * Declares a DELETE service call.
 *
 * @param path - Path template relative to the service base URL.
 * @param config - Optional call config (response Zod schema).
 *
 * @example
 * ```ts
 * class Example {
 *     @deleteCall('/items/:id')
 *     deleteItem(id: number): Promise<void> { return undefined as never; }
 * }
 * ```
 */
export const deleteCall = callDecorator('DELETE');

/**
 * Declares a PATCH service call.
 *
 * @param path - Path template relative to the service base URL.
 * @param config - Optional call config (response Zod schema).
 *
 * @example
 * ```ts
 * class Example {
 *     @patchCall('/items/:id')
 *     patchItem(id: number, body: Partial<Item>): Promise<Item> { return undefined as never; }
 * }
 * ```
 */
export const patchCall = callDecorator('PATCH');

/**
 * Declares a QUERY service call (RFC 9889 — safe method with a body).
 *
 * @param path - Path template relative to the service base URL.
 * @param config - Optional call config (response Zod schema).
 *
 * @example
 * ```ts
 * class Example {
 *     @queryCall('/items/search')
 *     searchItems(body: SearchQuery): Promise<Item[]> { return undefined as never; }
 * }
 * ```
 */
export const queryCall = callDecorator('QUERY');

/**
 * The HTTP verbs a service call maps to — re-exported from `@ndigo/http`
 * so a service module needs one import.
 */
export type { HTTPMethod } from '@ndigo/http';
