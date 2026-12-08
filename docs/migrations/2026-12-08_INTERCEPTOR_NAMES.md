# Interceptor Names Qualified by Pipeline

**Date:** 2026-12-08
**Breaking:** yes — public class and companion type names
**Tracking:** [#547](https://github.com/ndigo/ndigo/issues/547)

Every public interceptor now states the pipeline it plugs into:
`<Concern><Pipeline>Interceptor`, where the pipeline segment is one of
`Method`, `HTTP`, `RouteHandler`, `Service`, or `Router`. The segment is part
of the name, not an optional disambiguator.

The change removes the collision between `@ndigo/http`'s and
`@ndigo/resilience`'s `RetryInterceptor`, and removes names such as
`CachedInterceptor` and `TimeoutInterceptor` that did not say which pipeline
they belonged to. No deprecated aliases are provided: this is a pre-1.0 hard
rename, and the old names are gone from the public surface.

`RouterInterceptor`, `MappedRouterInterceptor`, `MappedServiceInterceptor`, and
the `*ServiceInterceptor` family already conformed and are unchanged.

## Upgrade

Rename imports and constructor calls. There is no behavioural change: the
classes, options, defaults, and ordering bands are identical.

```ts
// before
import { CacheInterceptor, RetryInterceptor } from '@ndigo/http';
import { RetryInterceptor as MethodRetry } from '@ndigo/resilience';

// after
import { CacheHTTPInterceptor, RetryHTTPInterceptor } from '@ndigo/http';
import { RetryMethodInterceptor } from '@ndigo/resilience';
```

If the old names were re-exported through an application barrel, update the
barrel as well. `Object.prototype.toString.call(...)` now prints the new class
name (`[object RetryHTTPInterceptor]`), because every interceptor's
`Symbol.toStringTag` changed with it.

## Class renames

### HTTP pipeline

| Package               | Before                          | After                               |
| :-------------------- | :------------------------------ | :---------------------------------- |
| `@ndigo/http`         | `AppResetInterceptor`           | `AppResetHTTPInterceptor`           |
| `@ndigo/http`         | `CacheInterceptor`              | `CacheHTTPInterceptor`              |
| `@ndigo/http`         | `ContentTypeInterceptor`        | `ContentTypeHTTPInterceptor`        |
| `@ndigo/http`         | `DataParameterInterceptor`      | `DataParameterHTTPInterceptor`      |
| `@ndigo/http`         | `ErrorNormalizationInterceptor` | `ErrorNormalizationHTTPInterceptor` |
| `@ndigo/http`         | `HeaderInterceptor`             | `HeaderHTTPInterceptor`             |
| `@ndigo/http`         | `IfModifiedInterceptor`         | `IfModifiedHTTPInterceptor`         |
| `@ndigo/http`         | `NotOKInterceptor`              | `NotOKHTTPInterceptor`              |
| `@ndigo/http`         | `ResponseTypeInterceptor`       | `ResponseTypeHTTPInterceptor`       |
| `@ndigo/http`         | `RetryInterceptor`              | `RetryHTTPInterceptor`              |
| `@ndigo/http`         | `StatusInterceptor`             | `StatusHTTPInterceptor`             |
| `@ndigo/http`         | `TimeoutInterceptor`            | `TimeoutHTTPInterceptor`            |
| `@ndigo/http`         | `TraceHeaderInterceptor`        | `TraceHeaderHTTPInterceptor`        |
| `@ndigo/http`         | `TransformInterceptor`          | `TransformHTTPInterceptor`          |
| `@ndigo/platform-web` | `FetchCredentialsInterceptor`   | `FetchCredentialsHTTPInterceptor`   |
| `@ndigo/platform-web` | `OfflineInterceptor`            | `OfflineHTTPInterceptor`            |
| `@ndigo/platform-web` | `RetryOnOfflineInterceptor`     | `RetryOnOfflineHTTPInterceptor`     |
| `@ndigo/auth-client`  | `AuthHeaderInterceptor`         | `AuthHeaderHTTPInterceptor`         |

### Method pipeline

| Package             | Before                      | After                             |
| :------------------ | :-------------------------- | :-------------------------------- |
| `@ndigo/resilience` | `RetryInterceptor`          | `RetryMethodInterceptor`          |
| `@ndigo/resilience` | `CircuitBreakerInterceptor` | `CircuitBreakerMethodInterceptor` |
| `@ndigo/cache`      | `CachedInterceptor`         | `CachedMethodInterceptor`         |
| `@ndigo/telemetry`  | `CountedInterceptor`        | `CountedMethodInterceptor`        |
| `@ndigo/telemetry`  | `TracedInterceptor`         | `TracedMethodInterceptor`         |
| `@ndigo/orm`        | `TransactionalInterceptor`  | `TransactionalMethodInterceptor`  |

### Route-handler pipeline

| Package                | Before                       | After                                    |
| :--------------------- | :--------------------------- | :--------------------------------------- |
| `@ndigo/dispatcher`    | `MappedHandlerInterceptor`   | `MappedRouteHandlerInterceptor`          |
| `@ndigo/platform-node` | `CORSInterceptor`            | `CORSRouteHandlerInterceptor`            |
| `@ndigo/platform-node` | `CSRFInterceptor`            | `CSRFRouteHandlerInterceptor`            |
| `@ndigo/platform-node` | `FeatureGateInterceptor`     | `FeatureGateRouteHandlerInterceptor`     |
| `@ndigo/platform-node` | `NodeSessionInterceptor`     | `NodeSessionRouteHandlerInterceptor`     |
| `@ndigo/platform-node` | `RateLimitInterceptor`       | `RateLimitRouteHandlerInterceptor`       |
| `@ndigo/platform-node` | `SecurityHeadersInterceptor` | `SecurityHeadersRouteHandlerInterceptor` |

## Companion type renames

Options and config interfaces carry the same pipeline segment as their class.

| Before                                | After                                           |
| :------------------------------------ | :---------------------------------------------- |
| `AuthHeaderInterceptorOptions`        | `AuthHeaderHTTPInterceptorOptions`              |
| `CacheInterceptorConfig`              | `CacheHTTPInterceptorConfig`                    |
| `CORSInterceptorOptions`              | `CORSRouteHandlerInterceptorOptions`            |
| `CSRFInterceptorOptions`              | `CSRFRouteHandlerInterceptorOptions`            |
| `CircuitBreakerInterceptorOptions`    | `CircuitBreakerMethodInterceptorOptions`        |
| `ErrorNormalizationInterceptorConfig` | `ErrorNormalizationHTTPInterceptorConfig`       |
| `FeatureGateInterceptorOptions`       | `FeatureGateRouteHandlerInterceptorOptions`     |
| `FetchCredentialsInterceptorConfig`   | `FetchCredentialsHTTPInterceptorConfig`         |
| `HeaderInterceptorConfig`             | `HeaderHTTPInterceptorConfig`                   |
| `OfflineInterceptorConfig`            | `OfflineHTTPInterceptorConfig`                  |
| `SecurityHeadersInterceptorOptions`   | `SecurityHeadersRouteHandlerInterceptorOptions` |
| `StatusInterceptorConfig`             | `StatusHTTPInterceptorConfig`                   |
| `TraceHeaderInterceptorOptions`       | `TraceHeaderHTTPInterceptorOptions`             |

## Support types stay unqualified

`InterceptorDenial`, `InterceptorLogger`, and `INTERCEPTOR_DENIAL_ATTRIBUTE` are
support types shared by every pipeline, not interceptor implementations. They
keep their names.

## Application examples

In-repo demos were renamed so the teaching examples follow the rule:

| App                    | Before                    | After                             |
| :--------------------- | :------------------------ | :-------------------------------- |
| `04-ndigo-todo-api`    | `JSONBodyInterceptor`     | `JSONBodyRouteHandlerInterceptor` |
| `05-ndigo-api`         | `AuditInterceptor`        | `AuditMethodInterceptor`          |
| `10-ndigo-conduit-web` | `AuthTokenInterceptor`    | `AuthTokenHTTPInterceptor`        |
| `10-ndigo-conduit-web` | `UnauthorizedInterceptor` | `UnauthorizedHTTPInterceptor`     |
