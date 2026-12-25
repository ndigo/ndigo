/**
 * Node.js platform integration: HTTP server, auto-configuration, and runtime adapters.
 *
 * @example
 * ```ts
 * import { ResponseEntity, ResponseEntityView } from '@ndigo/platform-node';
 * import { PathRoute } from '@ndigo/router';
 *
 * const entity = ResponseEntity.created({ id: 7 });
 * const document = await new ResponseEntityView().renderTo(entity, new PathRoute('/orders'));
 *
 * console.log(document.status); // 201
 * console.log(document.body); // '{"id":7}'
 * ```
 */
export {
    argumentValueConverters,
    createOptionalConverter,
    createStringSplitConverter,
    identityArgumentValueConverter,
    resolveConverter,
    toBooleanValue,
    toDateValue,
    toJSONStringValue,
    toNumberValue,
} from '@ndigo/dispatcher';
export type {
    ArgumentValueConversionContext,
    ArgumentValueConverter,
    ArgumentValueConverterRegistry,
    ConverterResolutionOptions,
    ResolverConverterOption,
} from '@ndigo/dispatcher';
export * from './aes-gcm-cipher';
export * from './context-tokens';
export * from './node-environment';
export * from './node-request';
export * from './request-scope';
export * from './default-error-resolvers';
export * from './multipart-file';
export * from './multipart-limits-config';
export * from './parse-multipart';
export * from './header-argument-resolver';
export * from './body-argument-resolver';
export * from './data-binding-argument-resolver';
export * from './request-part-argument-resolver';
export * from './cookie-argument-resolver';
export * from './request-session-argument-resolver';
export * from './file-system-resource-loader';
export * from './configure-argument-resolvers';
export * from './node-auto-configuration';
export * from './environment-flag-evaluator';
export * from './multipart-file-argument-resolver';
export * from './parameter-binding-error-resolver';
export * from './last-resort-error-resolver';
export * from './problem-details';
export * from './finalize-denial';
export * from './finalize-dispatch-error';
export * from './node-socket-session';
export * from './node-socket-session-registry';
export * from './file-system-router';
export * from './http-server';
export * from './node-http-server-adapter';
export type { SocketRequestAuthenticator } from './node-http-server-adapter';
export * from './graceful-shutdown';
export * from './node-application';
export * from './node-config-file-reader';
export * from './http-request-limits';
export * from './node-dispatcher';
export * from './node-view-target';
export * from './response-view-targeter';
// The status vocabulary an app needs to build `ResponseEntity` values,
// reachable without a direct @ndigo/http dependency.
export { ResponseStatus, ResponseStatuses } from '@ndigo/http';
export * from './response-entity';
export * from './response-entity-view';
export * from './static-file-view';
export * from './static-resource-handler';
export * from './static-resource-resolver';
export * from './static-controller';
export * from './cookie-parser';
export * from './cookie-builder';
export * from './csrf-interceptor';
export * from './session-cookie';
export * from './node-session-interceptor';
export * from './feature-gate-interceptor';
export * from './flag-context-resolver';
export * from './rate-limit-interceptor';
export * from './trusted-proxy';
export * from './cors-interceptor';
export * from './security-headers-interceptor';
export * from './server-sent-event-view';
export * from './openapi-docs-auto-configuration';
export * from './openapi-docs-controller';
export * from './swagger-ui-controller';
// The rate-limit vocabulary (types, the in-process limiter, the token, the
// awareness mixin) lives in `@ndigo/rate-limit`, a dependency apps do not
// reach under pnpm's strict layout. Re-exported here so an app can type a
// limiter or write a test double through the platform package it already has.
export {
    AsRateLimiterAware,
    FixedWindowRateLimiter,
    RATE_LIMITER,
    likeRateLimiter,
    likeRateLimiterAware,
    validateRateLimitPolicy,
    type RateLimitPolicy,
    type RateLimitResult,
    type RateLimiter,
    type RateLimiterAware,
} from '@ndigo/rate-limit';
