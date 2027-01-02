# @ndigo/router

> Routing primitives for Ndigo — route construction, feature routing, route partitions, and query/matrix-string helpers.

Ndigo Router provides routing primitives for Ndigo: a `Route`/`PathRoute` model with pattern params (`:id`, `{id}`) plus query- and matrix-string parsing; a `Router` with interceptor/middleware chains (`router.use('/path/:id', handler)`); a `FeatureRoutingRegistry` for feature-scoped routing in micro-frontend shells (activate/lock routes per feature); a `PartitionRouter` for partition-prefixed route trees that isolate route namespaces; and an interceptor execution chain with include/exclude patterns.

## Installation

```bash
pnpm add @ndigo/router
```

Prerequisites for every Ndigo package: Node.js ≥26 and pnpm ≥12.

## Getting Started

```ts
import { PathRoute, RouteDefinition } from '@ndigo/router';
import { DefaultFactory } from '@ndigo/factory';

const definition = new RouteDefinition('/users/{id}', new DefaultFactory());
const route = new PathRoute('/users/42');

console.log(definition.url({ id: '42' })); // '/users/42'
console.log(route.matches('/users/{id}')); // true
console.log(route.params?.id); // '42'
```

## Usage

### Feature-scoped routing

```ts
import { FeatureRoutingRegistry } from '@ndigo/router';

const registry = new FeatureRoutingRegistry();
registry.registerFeature({
    name: 'todo',
    prefix: '/todo',
    onActivate: () => activateTodoFeature(),
    onRoute: (route) => renderTodoRoute(route),
});

registry.navigate('/todo/active'); // activates 'todo' and routes '/active'
```

### Request headers on a route

Platform adapters attach request headers to the route as a transport-neutral
attribute. Read them with `getRequestHeaders(route)` or the case-insensitive
`getRequestHeader(route, name)` — for example in a custom `ProducerView` that
must inspect `Accept` or `If-None-Match` without importing a platform package:

```ts
import { PathRoute, getRequestHeader } from '@ndigo/router';

const route = new PathRoute('/feed');
const ifNoneMatch = getRequestHeader(route, 'If-None-Match');
const accept = getRequestHeader(route, 'Accept');
```

Multi-value headers are joined with `", "`; `getRequestHeaders` returns an
empty record when the host carries no request headers.

### Rebuilding the request URL

`route.data` mixes matrix parameters (path segments) with query parameters, so
re-serializing it as a query string moves matrix entries into the query.
`routeURL` and `routeQueryString` read the original request target instead,
keeping matrix parameters in place and preserving the original encoding
(`route.data` is `null` when the target carried no query string:
`new PathRoute('/signin').data === null`):

```ts
import { PathRoute, routeQueryString, routeURL } from '@ndigo/router';

const route = new PathRoute('/items;color=red?page=2&tag=a%20b');

routeQueryString(route); // 'page=2&tag=a%20b'
routeURL(route); // '/items;color=red?page=2&tag=a%20b'
```

### Route registry

`RouteRegistry.scanSources` reads `@routeMapping` decorator metadata from
controller classes and builds dotted route definitions for URL generation,
parsing, and introspection. A route's `value` may be a configuration-derived
path resolver (`() => string`); the registry evaluates it during the scan, so
`entries()` and `ndigo inspect` report the effective path. Resolvers must be
deterministic, synchronous, and return a non-empty string.

## API

The full API is at [`api/`](api/README.md) (generated; run `pnpm doc:api`). Primary exports live in
[`src/index.ts`](src/index.ts).

## Development

```bash
pnpm --filter @ndigo/router build:lib
pnpm --filter @ndigo/router test
```

## See Also

- [@ndigo/http](../ndigo-http/README.md) — `URLSearchParams`-aligned query parsing
- [@ndigo/host](../ndigo-host/README.md) — shell orchestration that consumes the feature registry

## Contributing

See [CONTRIBUTING.md](../../CONTRIBUTING.md).

## License

[ISC](../../LICENSE)
