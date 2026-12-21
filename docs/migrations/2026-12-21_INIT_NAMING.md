# Initializer (`*Init`) Naming for Constructor Inputs

**Date:** 2026-12-21
**Status:** Applied to `main` (pre-1.0, clean break)

## Why

Constructor input bags were named inconsistently: most ended in `Options`, some in `Config`, and a few in `Init`. The platform convention (`RequestInit` for `fetch`) already distinguishes the complete input consumed to create or initiate something (`*Init`) from optional tweaks to an existing operation (`*Options`). Ndigo's HTTP layer already followed it (`HTTPInit`, `RetryInit`, ...), so this migration aligns the rest of the framework with the same vocabulary.

## The rule

- `*Init` names the complete input consumed once to create an instance (constructor) or initiate an operation.
- `*Options` names optional tweaks for an already-configured operation, or a bag passed to a non-constructing function.
- Constructor parameters are named `init`.
- A type shared by several constructors is named for the shared role (`ResolverInit`), not for one class.
- A type that aliases or re-exports a platform type keeps the platform name (`ErrorOptions`, `RequestInit`).
- Retained private state is `#config` (follow-up); `settings` is reserved for user-facing APIs.

Example:

```typescript
// Before
class Cache {
    constructor(options: CacheOptions = {}) {}
}

// After
class Cache {
    constructor(init: CacheInit = {}) {}
}
```

## What changed

This guide covers constructor-bound types only. Factory-function bags and private fields are tracked separately. No runtime behavior changed: the migration renames types and parameters.

## Complete mapping

| Old                                             | New                                          |
| :---------------------------------------------- | :------------------------------------------- |
| `AIAgentOptions`                                | `AIAgentInit`                                |
| `AISDKModelOptions`                             | `AISDKModelInit`                             |
| `AttributeViewTargeterOptions`                  | `AttributeViewTargeterInit`                  |
| `AuthGuardDenialOptions`                        | `AuthGuardDenialInit`                        |
| `AuthHeaderHTTPInterceptorOptions`              | `AuthHeaderHTTPInterceptorInit`              |
| `AuthMatrixGuardOptions`                        | `AuthMatrixGuardInit`                        |
| `AuthStackOptions`                              | `AuthStackInit`                              |
| `BoundedCacheOptions`                           | `BoundedCacheInit`                           |
| `BreakerStateTrackerOptions`                    | `BreakerStateTrackerInit`                    |
| `CacheHTTPInterceptorConfig`                    | `CacheHTTPInterceptorInit`                   |
| `CacheManagerOptions`                           | `CacheManagerInit`                           |
| `CacheOptions`                                  | `CacheInit`                                  |
| `CircuitBreakerMethodInterceptorOptions`        | `CircuitBreakerMethodInterceptorInit`        |
| `ClusterRunnerOptions`                          | `ClusterRunnerInit`                          |
| `ConfigFileLoaderOptions`                       | `ConfigFileLoaderInit`                       |
| `ContextEventGatewayOptions`                    | `ContextEventGatewayInit`                    |
| `CORSRouteHandlerInterceptorOptions`            | `CORSRouteHandlerInterceptorInit`            |
| `CounterRateResolverOptions`                    | `CounterRateResolverInit`                    |
| `CredentialsAuthAdapterOptions`                 | `CredentialsAuthAdapterInit`                 |
| `CSRFRouteHandlerInterceptorOptions`            | `CSRFRouteHandlerInterceptorInit`            |
| `CSVViewOptions`                                | `CSVViewInit`                                |
| `DateTimeFormatterOptions`                      | `DateTimeFormatterInit`                      |
| `DrizzleDataSourceOptions`                      | `DrizzleDataSourceInit`                      |
| `EJSTemplateEngineOptions`                      | `EJSTemplateEngineInit`                      |
| `EJSViewOptions`                                | `EJSViewInit`                                |
| `EJSViewResolverOptions`                        | `EJSViewResolverInit`                        |
| `ErrorNormalizationHTTPInterceptorConfig`       | `ErrorNormalizationHTTPInterceptorInit`      |
| `FeatureContextMountManagerOptions`             | `FeatureContextMountManagerInit`             |
| `FeatureGateRouteHandlerInterceptorOptions`     | `FeatureGateRouteHandlerInterceptorInit`     |
| `FeatureMetricAggregatorOptions`                | `FeatureMetricAggregatorInit`                |
| `FeatureRoutingRegistryOptions`                 | `FeatureRoutingRegistryInit`                 |
| `FetchCredentialsHTTPInterceptorConfig`         | `FetchCredentialsHTTPInterceptorInit`        |
| `HeaderHTTPInterceptorConfig`                   | `HeaderHTTPInterceptorInit`                  |
| `HealthRegistryOptions`                         | `HealthRegistryInit`                         |
| `HostManagerOptions`                            | `HostManagerInit`                            |
| `HTTPServerOptions`                             | `HTTPServerInit`                             |
| `I18nextMessageSourceOptions`                   | `I18nextMessageSourceInit`                   |
| `IndexedDBConfig`                               | `IndexedDBInit`                              |
| `InMemoryQueueStoreOptions`                     | `InMemoryQueueStoreInit`                     |
| `InMemorySessionStoreOptions`                   | `InMemorySessionStoreInit`                   |
| `InProcessJobDriverOptions`                     | `InProcessJobDriverInit`                     |
| `InProcessLockDriverOptions`                    | `InProcessLockDriverInit`                    |
| `InProcessOutboxStoreOptions`                   | `InProcessOutboxStoreInit`                   |
| `IslandViewOptions`                             | `IslandViewInit`                             |
| `IslandViewResolverOptions`                     | `IslandViewResolverInit`                     |
| `JobQueueOptions`                               | `JobQueueInit`                               |
| `JobRunnerOptions`                              | `JobRunnerInit`                              |
| `JWTAdapterConfig`                              | `JWTAdapterInit`                             |
| `LibSQLJobStoreOptions`                         | `LibSQLJobStoreInit`                         |
| `LibSQLOutboxStoreOptions`                      | `LibSQLOutboxStoreInit`                      |
| `LibSQLQueueMessageStoreOptions`                | `LibSQLQueueMessageStoreInit`                |
| `LibSQLSessionStoreOptions`                     | `LibSQLSessionStoreInit`                     |
| `ListFormatterOptions`                          | `ListFormatterInit`                          |
| `ManagementAutoConfigurationOptions`            | `ManagementAutoConfigurationInit`            |
| `MCPHTTPEndpointOptions`                        | `MCPHTTPEndpointInit`                        |
| `MCPToolDeniedOptions`                          | `MCPToolDeniedInit`                          |
| `MCPToolRegistryOptions`                        | `MCPToolRegistryInit`                        |
| `MetricsControllerOptions`                      | `MetricsControllerInit`                      |
| `ModelAndViewOptions`                           | `ModelAndViewInit`                           |
| `NamespaceRelayValidationOptions`               | `NamespaceRelayValidationInit`               |
| `NdigoErrorOptions`                             | `NdigoErrorInit`                             |
| `NodeHTTPServerAdapterOptions`                  | `NodeHTTPServerAdapterInit`                  |
| `NodeSocketSessionRegistryOptions`              | `NodeSocketSessionRegistryInit`              |
| `NumberFormatterOptions`                        | `NumberFormatterInit`                        |
| `OfflineHTTPInterceptorConfig`                  | `OfflineHTTPInterceptorInit`                 |
| `OIDCAdapterConfig`                             | `OIDCAdapterInit`                            |
| `OpenAPIDocsAutoConfigurationOptions`           | `OpenAPIDocsAutoConfigurationInit`           |
| `OpenFeatureFlagEvaluatorOptions`               | `OpenFeatureFlagEvaluatorInit`               |
| `OutboxRelayOptions`                            | `OutboxRelayInit`                            |
| `PlaygroundConfig`                              | `PlaygroundInit`                             |
| `PropertyFlagProviderOptions`                   | `PropertyFlagProviderInit`                   |
| `RedisCacheManagerOptions`                      | `RedisCacheManagerInit`                      |
| `RedisCacheOptions`                             | `RedisCacheInit`                             |
| `RedisConnectionOptions`                        | `RedisConnectionInit`                        |
| `RedisJobDriverOptions`                         | `RedisJobDriverInit`                         |
| `RedisLockDriverOptions`                        | `RedisLockDriverInit`                        |
| `RedisRateLimiterOptions`                       | `RedisRateLimiterInit`                       |
| `RedisSocketFanoutOptions`                      | `RedisSocketFanoutInit`                      |
| `RelativeTimeFormatterOptions`                  | `RelativeTimeFormatterInit`                  |
| `RemoteSourceFetcherOptions`                    | `RemoteSourceFetcherInit`                    |
| `RemoteSourceOptions`                           | `RemoteSourceInit`                           |
| `ResolvedOpenAPIDocsOptions`                    | `ResolvedOpenAPIDocsInit`                    |
| `ResolverOptions`                               | `ResolverInit`                               |
| `RetryOnOfflineConfig`                          | `RetryOnOfflineInit`                         |
| `RouterOptions`                                 | `RouterInit`                                 |
| `RouteViewTargeterOptions`                      | `RouteViewTargeterInit`                      |
| `ScryptOptions`                                 | `ScryptInit`                                 |
| `SecurityHeadersRouteHandlerInterceptorOptions` | `SecurityHeadersRouteHandlerInterceptorInit` |
| `SelectorViewTargeterOptions`                   | `SelectorViewTargeterInit`                   |
| `SocketSessionHeartbeatOptions`                 | `SocketSessionHeartbeatInit`                 |
| `StaticHandlerOptions`                          | `StaticHandlerInit`                          |
| `StatusHTTPInterceptorConfig`                   | `StatusHTTPInterceptorInit`                  |
| `StatusViewResolverOptions`                     | `StatusViewResolverInit`                     |
| `STOMPBrokerOptions`                            | `STOMPBrokerInit`                            |
| `STOMPClientOptions`                            | `STOMPClientInit`                            |
| `STOMPFanoutOptions`                            | `STOMPFanoutInit`                            |
| `STOMPLimitOptions`                             | `STOMPLimitInit`                             |
| `SystemThemeResolverOptions`                    | `SystemThemeResolverInit`                    |
| `TaskSchedulerOptions`                          | `TaskSchedulerInit`                          |
| `TOONEncodeOptions`                             | `TOONEncodeInit`                             |
| `TraceHeaderHTTPInterceptorOptions`             | `TraceHeaderHTTPInterceptorInit`             |
| `WebComponentViewResolverOptions`               | `WebComponentViewResolverInit`               |
| `WebLocksLockDriverOptions`                     | `WebLocksLockDriverInit`                     |
| `WebOpenFeatureFlagEvaluatorOptions`            | `WebOpenFeatureFlagEvaluatorInit`            |
| `WebSocketClientOptions`                        | `WebSocketClientInit`                        |
| `WebSocketServerInstrumentationOptions`         | `WebSocketServerInstrumentationInit`         |

## Factory-function follow-up

Types consumed exclusively by factory/initializer functions (`create*`, `build*`, `from*`, static `create`) were renamed in a second pass, and their parameters are now `init`:

| Old                            | New                     |
| :----------------------------- | :---------------------- |
| `ConditionBuilderOptions`      | `ConditionBuilderInit`  |
| `ConversionServiceOptions`     | `ConversionServiceInit` |
| `CreateNodeApplicationOptions` | `NodeApplicationInit`   |
| `CreateNodeContextOptions`     | `NodeContextInit`       |
| `CreateWebApplicationOptions`  | `WebApplicationInit`    |
| `DrizzleAdapterOptions`        | `DrizzleAdapterInit`    |
| `FormattingServiceOptions`     | `FormattingServiceInit` |
| `FromConfigOptions`            | `FromConfigInit`        |
| `HTTPConfig`                   | `HTTPClientInit`        |
| `LazyHistogramOptions`         | `LazyHistogramInit`     |
| `MCPHostOptions`               | `MCPHostInit`           |
| `MCPServerOptions`             | `MCPServerInit`         |
| `ShellContextOptions`          | `ShellContextInit`      |

These keep `*Options` because they are shared with non-factory operations or are plain attribute bags: `AppServerOptions` (also `startAppServer`), `FeatureContextOptions` (extended by `FeatureRegistrationOptions`), `RegistryServerOptions` (also `register*`), `SessionCookieOptions` (build/clear cookie), `VerifyOptions` (also `runVerification`), and test-only fixture types.

## Migrating consumer code

1. Rename imports and annotations using the table above.
2. Rename constructor arguments positionally only if you relied on parameter names in documentation; the parameter name changed from `options`/`config` to `init`.
3. Subclasses that override a constructor should rename their parameter to `init` as well.
4. Object literals passed to constructors keep their shape; only the type name changed.

Downstream repositories that import these types: `ndigo-ui` (`BrowserThemeBootstrapOptions`), and any consumer referencing the renamed types through generated API docs or `docs/llms.txt`.

## Follow-ups

- None: factory-function input bags are covered above, and private retained state is standardized on `#config` (internal, no consumer migration).
