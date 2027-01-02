# Routing & Route Conditions

A route is the value every Ndigo handler receives. It carries the path, the
method, query and matrix data, parsed parameters, headers/cookies/body, and an
attribute bag. Routing is the two-step decision that turns an incoming path into
a handler: match the path, then match the conditions.

This guide covers the path grammar, the mapping decorators, the condition
builders, precedence and 404/405 behavior, and the router primitives used by
browser shells.

**Use for:** mapping URLs to handlers, gating on query, matrix, method, and access conditions.

**Not for:** argument extraction ([Argument Binding](argument-binding.md)) or validation ([Request Validation](request-validation.md)).

**Audience:** Node and browser application developers · **Prerequisites:** [Building a Node API](building-a-node-api.md) (Node) or [Building a Browser App](building-a-browser-app.md) (browser) · **Reference app (monorepo only):** [apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api), [apps/09-ndigo-httpbin](https://github.com/ndigo/ndigo/tree/main/apps/09-ndigo-httpbin)

## What you'll learn

- Write path patterns with `:id`, `{id}`, and `{*rest}`.
- Derive a route path from configuration at boot.
- Compose class-level and method-level mappings.
- Gate a mapping on query, matrix, method, and access conditions.
- Predict which mapping wins when several match.
- Use `Router`, `PartitionRouter`, and `FeatureRoutingRegistry` in a shell.

## 1. The route value

`PathRoute` implements the platform-neutral `Route` contract. It parses the
path into segments (each with its own matrix data) and exposes the query string,
params, method, and attributes:

```ts
import { PathRoute } from '@ndigo/router';

const route = new PathRoute('/products/42;color=red?filter=active');
route.path; // 'products/42' — segment names only: no leading slash, matrix params, or query
route.raw; // '/products/42;color=red?filter=active' — the original request target
route.resolveParams('/products/:id'); // { id: '42' }
route.data; // { filter: 'active' } — the query; matrix params live on each segment
```

The same contract is produced by the Node HTTP adapter and the browser router.
Handlers and interceptors read it; they do not construct it.

## 2. Path patterns

Three segment forms are supported:

| Pattern           | Matches                                | Params     |
| ----------------- | -------------------------------------- | ---------- |
| `/users/:id`      | one segment                            | `{ id }`   |
| `/users/{id}`     | one segment (brace form)               | `{ id }`   |
| `/assets/{*file}` | the rest of the path, slashes included | `{ file }` |

`resolveParams(pattern)` returns `null` when the segment count does not match.
Wildcards are greedy and must be the last segment. Trailing-slash spelling is
normalized (`/foo` and `/foo/` share one radix node), so choose one spelling for
your own links and expect both to resolve.

Two mapping-path rules follow from the same normalization:

- `@requestMapping('')` is rejected when the module is imported
  (`@routeMapping("") is not allowed. Use @routeMapping("/") for the root route.`);
  use `'/'` for the root.
- A class-level `'/'` plus a method-level `'/'` concatenates to `'//'`, which
  works because empty segments are dropped in the radix tree. Both of these
  serve the root:

```ts
@requestMapping('/')
class StatusController {
    @getMapping('/')
    status() {
        return { status: 'ok' };
    }
}
```

Query and matrix data are parsed into `route.data`; use `queryValue` /
`matrixValue` ([Argument Binding](argument-binding.md)) rather than reading it by hand in a handler.
`route.data` is `null` when the request target carried no query string
(`new PathRoute('/signin').data === null`): `queryValue('x')` then resolves to
the parameter's default (normally `null`) and `queryValue()` to `{}` — never a
`TypeError`. Read hand access with `route.data?.[name]`.

## 3. Mapping decorators

A handler is declared with a verb decorator or a method-agnostic
`@requestMapping`:

```ts
import { getMapping, postMapping, requestMapping } from '@ndigo/dispatcher';

@requestMapping('/api') // class-level path context
class ProductController {
    @getMapping('/products/:id')
    getProduct(route: Route) {
        return { id: route.resolveParams('/products/:id')?.id };
    }

    @postMapping('/products')
    createProduct() {
        return { created: true };
    }

    @requestMapping({ value: '/products/search', method: 'QUERY' })
    searchProducts() {
        return { items: [] };
    }
}
```

Class-level and method-level mappings compose: the class value is the prefix,
the method value is appended. `@getMapping` and friends are method-only; a
class-level verb mapping is a configuration error. `@requestMapping` accepts any
method (including the [RFC 10008](https://www.rfc-editor.org/rfc/rfc10008.html) `QUERY` method).

Route decorators do not stack: a method carries one mapping, so
`@getMapping('/a') @getMapping('/b')` on one method keeps only `/b`. Declare one
method per route.

A methodless `@requestMapping` accepts every HTTP method. `RouteRegistry`
derives its dotted key from the class and method paths: class
`@requestMapping('/mcp')` plus method `@requestMapping('/')` yields `mcp.index`
(the root method path derives `index`); pass an explicit `name` to override the
derived key. `ndigo inspect` mapping rows omit `httpMethods` for methodless
mappings, and [OpenAPI](openapi-and-api-docs.md) omits them entirely.

**HEAD falls back to GET.** A `HEAD` request matches a `GET`-constrained mapping
when no explicit `HEAD` mapping exists (RFC 9110 §9.3.2); an explicit `HEAD`
mapping is more specific and wins regardless of registration order. The Node
response writer keeps the headers and suppresses the body for `HEAD`, so a
`GET` handler serves `HEAD` without a separate mapping — including conditional
GET (`If-None-Match` matching returns a `304`). Add a separate `@requestMapping`
with `method: 'HEAD'` only when `HEAD` needs different headers or metadata.

### Configuration-derived paths

Any route path may be a zero-argument resolver instead of a literal. The
resolver runs when the mapping registers at boot — never per request — so the
resolved path is what dispatch, `RouteRegistry`, `ndigo inspect` (both `routes`
and `mappings`), and OpenAPI all see. This mounts a handler at an effective path
computed from configuration without a catch-all route or a fixed prefix:

```ts
import { getMapping, parameters, requestMapping, queryValue, routeValue } from '@ndigo/dispatcher';
import type { Route } from '@ndigo/router';

// e.g. redirectUri = 'https://app.example.com/login/oidc/callback'
const callbackPath = () => new URL(config.oidc.redirectUri).pathname;

@requestMapping('/')
class OidcCallbackController {
    @getMapping(callbackPath)
    @parameters({
        code: queryValue('code'),
        state: queryValue('state'),
        route: routeValue(),
    })
    callback(code: string | null, state: string | null, route: Route) {
        return { code, state };
    }
}
```

Class-level and method-level resolvers compose like literal paths: a class
`@requestMapping(() => '/tenants/' + tenant())` plus `@getMapping('/callback')`
mounts at `/tenants/<tenant>/callback`, while a class `'/'` composes as the
identity so a method resolver can return an absolute path from configuration.

Resolvers must be synchronous, deterministic, and side-effect free; the
resolver runs once for the dispatcher mapping and once for the route registry at
boot. Returning an empty or non-string path fails registration with an error, so
a misconfigured path never silently disappears. The same lazy form works on
`@requestMapping`, verb decorators, `@socketMapping`, and `@stompMapping`, and
inside `{ value: () => path }` configurations. See
[Browser Authentication & OIDC §6](browser-authentication-and-oidc.md#6-the-server-callback-bridge)
for mounting an OIDC callback this way.

## 4. Conditions

Conditions narrow a mapping beyond the path. They are declared on the mapping
configuration:

```ts
import { getMapping, queryParamCondition, matrixParamCondition } from '@ndigo/dispatcher';

@getMapping({
    value: '/products',
    queryParams: 'filter=active, sort',
})
listActive() {
    return { items: [] };
}

@getMapping({
    value: '/products/:id',
    matrixParams: matrixParamCondition('color', 'red'),
})
getRedProduct() {
    return { product: null };
}
```

| Condition     | Configuration               | Expression syntax                            |
| ------------- | --------------------------- | -------------------------------------------- |
| Query params  | `queryParams`               | `name`, `name=value`, `!name`, `name!=value` |
| Matrix params | `matrixParams`              | same syntax; matches any path segment        |
| HTTP method   | `method` / verb decorator   | fixed by the decorator                       |
| Access        | `private` (default `false`) | public vs private mapping                    |

Multiple expressions are comma-separated and must **all** match. The builders
(`queryParamCondition`, `matrixParamCondition`) produce the same strings with
a negation option (`{ negate: true }`). Names and values are **always
case-sensitive** (strict equality; a repeated key matches when any array
element equals the expected value) — there is no case-insensitivity option.

**Matrix condition scope.** Matrix parameters live on individual path segments
(`/products/42;color=red` puts `color` on the `42` segment), but a `matrixParams`
mapping condition has no segment selector: each expression matches when **any**
route segment carries it, and multiple expressions may match on different
segments. So `/incidents;view=compact/5` satisfies a `view=compact` condition on
`/incidents/:id` even though the parameter is on the first segment. If a matrix
parameter must belong to a specific segment, validate it in the handler (or use
a query condition instead).

Conditions are part of the mapping identity: two handlers may share a path and
differ by query/matrix/method.

### Naming same-path variants

Give each same-path variant an explicit `name`:

```ts
@requestMapping('/incidents')
class IncidentsController {
    @getMapping({ value: '/', name: 'listIncidents', queryParams: '!view' })
    list() {
        return [];
    }

    @getMapping({ value: '/', name: 'compactList', queryParams: 'view=compact' })
    compactList() {
        return [];
    }
}
```

- **Dispatcher mapping info.** The explicit name becomes
  `RouteMappingInfo.name` / `explicitName` and the mapping registry's
  `mappingName` (`getHandlerMethodsForMappingName('compactList')`); without a
  `name` the dispatcher derives the name from the merged class+method path.
  `RouteMappingInfo.queryParams()` / `matrixParams()` expose the condition
  expressions; `RouteMappingInfo.patterns()` / `method()` remain the path/method
  read models.
- **`RouteRegistry` and `ndigo routes --json`.** `RouteRegistry` derives its
  dotted key from the class key + method key (`<class-key>.<method-key>`); the
  explicit `name` is the method key, so the example yields
  `incidents.listIncidents` and `incidents.compactList`. Without an explicit
  name both variants derive the same key (e.g. `incidents.index`) and the last
  registration silently overwrites the earlier one. Conditioned routes also
  carry `method`, `queryParams`, and `matrixParams` metadata in the manifest
  route rows.
- **`ndigo inspect --json`.** Mapping rows include `name` (when explicit),
  `queryParams`, `matrixParams`, `httpMethods`, and `handler` (`class` +
  `method`), so a consumer can match each request condition to its handler.
  Route rows for conditioned mappings include the same method/condition
  metadata.
- **OpenAPI.** Colliding conditioned mappings for one path + method are not
  dropped: the first registered mapping is the operation and the remaining
  variants are carried in `x-ndigo-variants` (each a full operation object with
  its own `x-ndigo-handler`, `x-ndigo-queryParams`/`x-ndigo-matrixParams`, and
  `x-ndigo-mappingName` when explicit). See
  [OpenAPI & API Docs](openapi-and-api-docs.md).

## 5. Precedence, 404, and 405

The Node dispatcher uses a radix tree plus a candidate list per canonical
pattern:

1. The tree finds the path node and extracts path params.
2. Candidates for that pattern are filtered by **non-method** conditions
   (query and matrix) first. A candidate that fails one of those is dropped
   entirely — it never becomes a method-mismatch candidate and never
   contributes to `Allow`.
3. Among the candidates that pass query/matrix filtering, those that fail the
   method condition are recorded as method-mismatch candidates; the rest are
   method matches. When several method matches remain, the most specific
   mapping wins (`compareTo`); ties keep the first registration.
4. No path match → **404**. Path matches, but no candidate passes the
   non-method conditions (all were dropped in step 2) → **404**. Path matches
   and at least one candidate passes the non-method conditions, but none
   accepts the request method → **405** with an `Allow` header listing the
   methods of only those non-method-matching candidates (OPTIONS is exempt and
   reaches the interceptors). No view for a resolved handler → **404**.

**Why an unmatched query value can answer `405 Allow: POST`.** Because
method-mismatch classification happens _after_ query/matrix filtering, a
mapping with the same path but a **different** method and no failing query
condition can be the last candidate standing:

```ts
@requestMapping('/incidents')
class IncidentsController {
    @getMapping({ value: '/', queryParams: 'view=compact' })
    compact() {
        return [];
    }

    @getMapping({ value: '/', queryParams: 'view=full' })
    full() {
        return [];
    }

    @postMapping('/')
    create() {
        return { created: true };
    }
}
```

`GET /incidents?view=bogus` fails both GET query conditions (dropped in step 2);
the unconstrained `POST /incidents` passes the non-method conditions and fails
only the method condition, so the server answers **405** with `Allow: POST` —
not `404`. `Allow` lists methods of candidates that matched the path and the
non-method conditions, not every method registered on the path. If no
unconstrained other-method mapping existed, the same request would answer
`404`. To keep unknown query values on `404`, register an unconstrained `GET`
fallback (or add the same query guard to every method on that path) rather than
relying on registration order.

This is why two mappings on the same path are safe: differ by a condition and
the dispatcher picks the right one deterministically. Do not rely on
registration order when the conditions do not distinguish the mappings.

## 6. Routers, partitions, and features

`@ndigo/router` provides the browser-side primitives. A `Router` runs
interceptor/middleware chains with include/exclude patterns:

```ts
import { Router } from '@ndigo/router';

const router = new Router();
router.use('/users/:id', (route) => {
    const id = route.resolveParams('/users/:id')?.id;
    return renderUser(id);
});
```

For a shell with feature partitions, `PartitionRouter` mounts a feature at a
prefix and passes it the stripped route; `FeatureRoutingRegistry` layers
activation policy (exclusive/shared) and lifecycle callbacks on top:

```ts
import { FeatureRoutingRegistry } from '@ndigo/router';

const registry = new FeatureRoutingRegistry();
registry.registerFeature({
    name: 'todo',
    prefix: '/todo',
    onActivate: () => mountTodo(),
    onRoute: (route) => renderTodo(route),
});

registry.navigate('/todo/active'); // activates 'todo', routes '/active'
```

Use `FeatureRoutingRegistry` with `@ndigo/host` ([Micro Frontends](micro-frontends.md)) when features are
separate contexts. A plain browser app usually needs only the web preset's
router ([Building a Browser App](building-a-browser-app.md)).

## 7. Pitfalls

- **Verb decorators are method-only.** Put the shared prefix on the class with
  `@requestMapping`.
- **Wildcards must be last.** `{*file}` cannot be followed by another segment.
- **Conditions are ANDed.** A comma means "all", not "any".
- **405 is not 404.** A method mismatch after non-method filtering keeps the
  path and returns `Allow`; check which candidates survived query/matrix
  filtering before assuming `Allow` lists every method on the path.
- **Matrix conditions match any segment.** A `matrixParams` condition has no
  segment selector; validate per-segment ownership in the handler when it
  matters.
- **Conditions are case-sensitive.** Names and values compare with strict
  equality; there is no case-insensitive builder option.
- **Trailing-slash spelling is normalized.** Do not register both spellings
  expecting different handlers.
- **Access `private` is routing metadata, not authentication.** Role checks
  live in `@ndigo/auth-server` ([Authentication & Sessions](authentication-and-sessions.md)).

## See also

- [Building a Browser App](building-a-browser-app.md) — the shell router
- [Argument Binding](argument-binding.md) — reading path/query/matrix values
- [Errors & Problem Details](errors-and-problem-details.md) — 404/405/406 shapes
- [`@ndigo/router`](../../packages/ndigo-router/README.md) — `Route`, `Router`, partitions
- [`@ndigo/dispatcher`](../../packages/ndigo-dispatcher/README.md) — mappings and conditions
