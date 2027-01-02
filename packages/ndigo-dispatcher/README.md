# @ndigo/dispatcher

> Platform-independent request dispatch for Ndigo: maps routes to handlers, binds parameters, runs interceptors, resolves errors, renders views.

Platform-independent request dispatch for Ndigo: maps routes to handler methods, binds parameters, runs interceptors, resolves errors, and renders the resulting view.

## Installation

```bash
pnpm add @ndigo/dispatcher
```

Prerequisites for every Ndigo package: Node.js ≥26 and pnpm ≥12.

## Getting Started

```ts
import { configuration } from '@ndigo/context';
import { requestMapping, getMapping, parameters } from '@ndigo/dispatcher';
import { pathVariable, queryValue, bodyValue, asNumber } from '@ndigo/dispatcher';

@requestMapping('/api')
class GreetingController {
    @getMapping('/greet/:name')
    @parameters({ name: pathVariable('name'), lang: queryValue('lang') })
    greet({ name, lang }) {
        return `Hello, ${name}!`;
    }
}

@configuration
class AppConfig {
    // the dispatcher + radix handler mapping are auto-wired by the
    // platform auto-configuration (NodeAutoConfiguration / boot)
}
```

## Usage

### Parameter binding

`@parameters` uses typed extractors (`pathVariable`, `queryValue`, `bodyValue`, `attributeValue`, `requestSessionValue`, `requestSignalValue`) wrapped by converters (`asNumber`, `asJson`, `asUUID`); resolver selection is cached per parameter.

### Conditions, interceptors, errors

Handlers match on route conditions (matrix params, query params, patterns), run interceptor chains (`applyPreHandle`/`applyPostHandle`, plus optional `applyTransformResult` for replacing the handler result before rendering), and resolve errors through pluggable resolvers (401/403 denials, binding errors, last-resort 500). Route resolution looks up the radix tree, then filters candidates by route conditions and selects the most specific mapping. The benchmark suite measures raw lookup parity and full handler resolution separately; see [`BENCHMARKS.md`](../../BENCHMARKS.md) for the numbers, environment, and limitations.

Route conditions and `RouteMappingInfo` implement the core
`ResultMatcher<Route, Result>` contract: `match(route)` returns a narrowed result
or `null`. Use that result directly; custom conditions implement `match`.
Context-dependent `compareTo(other, route)` is unchanged.

`RouteMappingInfo` exposes read models for introspection: `patterns()`,
`method()`, `queryParams()`, `matrixParams()`, and the explicit `name` /
`explicitName` (from `@routeMapping({ name })`). Explicit names override the
derived path-based mapping name in the registry (`getHandlerMethodsForMappingName`)
and are the recommended way to distinguish same-path conditioned variants.

### Configuration-derived paths

A mapping path may be a zero-argument resolver (`RoutePath`) evaluated when the
mapping registers at boot, never per request. Dispatch, `RouteRegistry`,
`ndigo inspect`, and OpenAPI then all report the effective path — no catch-all
route or fixed prefix is needed:

```ts
import { getMapping, requestMapping } from '@ndigo/dispatcher';

const config = { oidc: { redirectUri: 'https://app.example.com/login/oidc/callback' } };
const callbackPath = () => new URL(config.oidc.redirectUri).pathname;

@requestMapping('/')
class OidcCallbackController {
    @getMapping(callbackPath)
    callback() {
        return { ok: true };
    }
}
```

The resolver also works inside `{ value: () => path }` configurations and on
`@socketMapping` / `@stompMapping`; class- and method-level resolvers compose
like literal paths. Resolvers must be synchronous, deterministic, and
side-effect free — returning an empty or non-string path throws at
registration. See
[Routing & Route Conditions](../../docs/guides/routing-and-route-conditions.md#configuration-derived-paths).

## API

The full API is at [`api/`](api/README.md) (generated; run `pnpm doc:api`). Primary exports live in
[`src/index.ts`](src/index.ts).

- **Decorators** — `@requestMapping`, `@getMapping`, `@socketMapping`, `@parameters`
- **Parameter helpers** — `pathVariable`, `queryValue`, `bodyValue`, `attributeValue`, `requestSessionValue`; converters `asNumber`, `asJson`, `asUUID`
- **Interceptors** — `RouteHandlerInterceptor` (`preHandle`, `postHandle`, optional `transformResult`, `completeHandle`), `MappedRouteHandlerInterceptor`
- **Core classes** — `RadixMetadataHandlerMapping`, `ModelAndView`, `createDefaultArgumentResolvers`

## Development

```bash
pnpm --filter @ndigo/dispatcher build:lib
pnpm --filter @ndigo/dispatcher test
```

## See Also

- [@ndigo/view](../ndigo-view/README.md) — the view layer dispatcher renders
- [@ndigo/router](../ndigo-router/README.md) — browser routing primitives
- [@ndigo/platform-node](../ndigo-platform-node/README.md) — `NodeDispatcher` writes rendered output to the HTTP response
- [@ndigo/platform-web](../ndigo-platform-web/README.md) — browser dispatch

## Contributing

See [CONTRIBUTING.md](../../CONTRIBUTING.md).

## License

[ISC](../../LICENSE)
