/**
 * Public API of `@ndigo/service` — declarative service calls and interceptors.
 *
 * Provides the `@service` decorator and client helpers for typed remote
 * service calls, plus interceptors for cross-cutting concerns.
 *
 * @example
 * ```ts
 * import { getCall, service } from '@ndigo/service';
 *
 * @service('UserService', { baseUrl: 'https://users.example.com' })
 * class UserServiceClient {
 *     @getCall('/users/:id')
 *     getUser(id: string): Promise<{ id: string }> {
 *         throw new Error('implemented by the service runtime');
 *     }
 * }
 * ```
 */
export {
    MappedServiceInterceptor,
    Service,
    ServiceExecutionChain,
    likeCompletionAwareServiceInterceptor,
    likeErrorAwareServiceInterceptor,
    likeInitializationAwareServiceInterceptor,
    likeRequestAwareServiceInterceptor,
    likeResponseAwareServiceInterceptor,
    likeServiceInterceptor,
} from './service';

export type {
    ServiceInit,
    ServiceInterceptor,
    CompletionAwareServiceInterceptor,
    ErrorAwareServiceInterceptor,
    InitializationAwareServiceInterceptor,
    RequestAwareServiceInterceptor,
    ResponseAwareServiceInterceptor,
} from './service';

export * from './service-registry';
export * from './telemetry-hooks';
export * from './request-id-correlation';

// Declarative service clients
export { service, getCall, postCall, putCall, deleteCall, patchCall, queryCall } from './service-decorators';
export {
    getServiceConfig,
    getServiceCalls,
    SERVICE_METADATA_KEY,
    SERVICE_CALL_METADATA_KEY,
} from './service-decorators';
export type { ServiceClientConfig, ServiceCallConfig } from './service-decorators';
export { serviceClient, fillPathTemplate, resolveCallBody, SERVICE_NAME_HEADER } from './service-client';
export { ServiceClientError } from './service-client-error';
export type { ServiceClientFailure } from './service-client-error';
export { parseServerSentEvents, ServerSentEventParser } from './server-sent-events';
export type { ServerSentEvent } from '@ndigo/core';
