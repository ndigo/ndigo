# The HTTP Client

Your app will call another service — an API, a webhook, a file host. The HTTP client gives Node and browser code one Fetch-based API with a base URL, defaults, interceptors, and typed query/matrix parsing, so request behavior stays consistent across runtimes.

**Use for:** outbound HTTP calls from server handlers or browser code.

**Not for:** inbound requests; use route handlers for those. Use a typed service client ([Typed Service Clients & SSE](typed-service-clients-and-sse.md)) when the call shape should be declared once.

`@ndigo/http` provides the `HTTP` class and the interceptor chain.

**Audience:** Node and browser application developers · **Prerequisites:** Workspace bootstrapped; no prior guide required · **Reference app (monorepo only):** [apps/08-ndigo-views](https://github.com/ndigo/ndigo/tree/main/apps/08-ndigo-views), [apps/19-ndigo-hn](https://github.com/ndigo/ndigo/tree/main/apps/19-ndigo-hn)

## What you'll learn

- Create a client with `HTTP.create` and send every verb.
- Use the interceptor lifecycle hooks and built-ins.
- Compose request/response body transforms.
- Parse query and matrix strings.
- Add caching, offline queueing, and retries.

## 1. Create a client

`HTTP.create(config)` is the recommended standalone entry point. It accepts the
default Fetch `RequestInit` surface plus three client-specific keys:

```ts
import { HTTP, TimeoutHTTPInterceptor, ContentTypeHTTPInterceptor } from '@ndigo/http';

const api = HTTP.create({
    baseURL: 'https://api.example.com/',
    headers: { 'Content-Type': 'application/json' },
    params: { version: 'v2' }, // merged into every request's query string
    interceptors: [new TimeoutHTTPInterceptor(5000), new ContentTypeHTTPInterceptor()],
});
```

- `baseURL` — base for relative inputs; a relative base is ignored (the
  platform default applies) so absolute inputs never throw at parse time.
- `headers` / `params` — instance defaults, merged with per-request values.
- `fetch` — a custom Fetch implementation (defaults to `globalThis.fetch`).
- `requestTransforms` / `responseTransforms` — body transform pipelines (added
  as an internal `TransformHTTPInterceptor`).

Under dependency injection, either construct `new HTTP(interceptors, init, fetch)`
directly or implement `HttpAware` and let the application context's `http`
entry (registered by `NodeAutoConfiguration` / `WebAutoConfiguration`) be
injected; `create` is a thin wrapper over the constructor.

## 2. Send requests

Every verb is a thin wrapper over `request(input, init)` that sets the method:

```ts
const res = await api.get('/users/42');
const created = await api.post('/users', { body: JSON.stringify({ name: 'Ada' }) });
await api.put('/users/42', { body: JSON.stringify({ name: 'Grace' }) });
await api.patch('/users/42');
await api.delete('/users/42');
```

Verbs: `get`, `head`, `options`, `post`, `put`, `patch`, `delete`, `connect`,
`trace`, plus `request` for anything else. `input` is resolved against
`baseURL`; instance and request `params` are merged onto the URL.

## 3. Interceptors

An interceptor declares which hooks it implements; the chain runs them in
order:

| Hook           | When                                                    |
| :------------- | :------------------------------------------------------ |
| `preInit`      | before the request is built — veto by returning `false` |
| `preRequest`   | can replace the `Request` (auth/header rewrites)        |
| `postResponse` | after Fetch resolves — can replace the `Response`       |
| `postError`    | on a thrown fetch/transform error — can normalize it    |
| `postComplete` | always, after the response/error is settled             |

Built-in interceptors cover the common cases: `TimeoutHTTPInterceptor`,
`ContentTypeHTTPInterceptor`, `HeaderHTTPInterceptor`, `RetryHTTPInterceptor`,
`CacheHTTPInterceptor`, `TraceHeaderHTTPInterceptor`, `AppResetHTTPInterceptor`,
`ErrorNormalizationHTTPInterceptor`, `NotOKHTTPInterceptor`, `ResponseTypeHTTPInterceptor`,
and the response-code/class mappers. Compose them in `interceptors`:

```ts
import { HTTP, RetryHTTPInterceptor, ErrorNormalizationHTTPInterceptor } from '@ndigo/http';

const api = HTTP.create({
    baseURL: 'https://api.example.com/',
    interceptors: [new ErrorNormalizationHTTPInterceptor(), new RetryHTTPInterceptor()],
});
```

`MappedHTTPInterceptor(wrapped, includePatterns, excludePatterns?)` runs the
wrapped interceptor only when the request URL matches an include pattern and no
exclude pattern (exclusions win). Patterns are matched against both the
resolved absolute URL and its pathname, so a path-only pattern like `'/api/*'`
works exactly as documented regardless of origin, while an absolute pattern
like `'https://api.example.com/api/*'` scopes the interceptor to one origin.

Order matters: a later interceptor can replace the `Request`, so identity-
sensitive interceptors (retry caching, offline replay) must account for that —
see the review register in the project issue tracker.

`RetryHTTPInterceptor` retries transient **transport failures** (no HTTP
response: a fetch `TypeError`, DNS or connection failure) by default,
independently of `retryStatusCodes` — do not add the placeholder `418` to that
list. Real HTTP responses are still filtered by `retryStatusCodes` (default
`408`, `429`, `500`, `502`, `503`, `504`); set `retryTransport: false` to
retry only response statuses. Caller aborts are never retried.

## 4. Body transforms and parsers

`requestTransforms` / `responseTransforms` run on the way out and back in
(JSON encode/decode, shaping) behind a single `TransformHTTPInterceptor`:

```ts
const api = HTTP.create({
    baseURL: 'https://api.example.com/',
    responseTransforms: [(body) => ({ ...body, receivedAt: Date.now() })],
});
```

`QueryString` and `MatrixString` parse the two path/query vocabularies the
framework also uses server-side, so client and server agree byte for byte:

```ts
import { QueryString, MatrixString } from '@ndigo/http';

const params = QueryString.parse('a=1&a=2&b=3'); // { a: ['1','2'], b: '3' }
```

## 5. Browser patterns

- Deduplicate in-flight requests by keying `memoize` (guide 19) on the URL +
  params; reuse the promise instead of re-fetching.
- Retry only idempotent verbs; surface a user-visible error envelope on final
  failure rather than throwing to the renderer.
- Keep auth tokens in memory or httpOnly cookies, never `localStorage`, and
  refresh through the interceptor chain.

### Response caching (`CacheHTTPInterceptor`)

`CacheHTTPInterceptor` caches 200 GET/HEAD responses in memory by
`method:url` (plus an optional `partitionKey`), honoring TTL, LRU size, and
`Vary`.

- **Browser credentials are denied by default.** Browsers attach HttpOnly
  cookies after interceptors run, so the cache cannot see them. Requests with
  visible `Authorization`/`Cookie` headers, `credentials: 'include'`, or
  `credentials: 'same-origin'` to the current page origin are neither served
  from nor stored in the cache unless the app opts in with
  `cacheCredentialed: true`. Public endpoints can instead pass
  `credentials: 'omit'`. When opting in, supply a `partitionKey(request)` (for
  example the current principal id) and call `delete(...)`/`clear()` on logout
  so one user's response is never replayed to another.
- **`no-cache` refreshes; `no-store` does not store.** A request matching
  `cacheBustingHeaders` (default `Cache-Control: no-cache`) or carrying
  `Cache-Control: no-cache` invalidates its existing entry and stores the
  fresh response if it is cacheable. `Cache-Control: no-store` invalidates and
  never stores. `delete(requestOrUrl, method?)` and `clear()` expose explicit
  invalidation (for example on logout or after a mutation).
- **Missing `response.url` falls back to the request URL.** Stub/mock
  responses built with `new Response(...)` have an empty `url`; the cache uses
  the sent request's URL as the key when available. If neither the response
  nor the request carries a URL, the response is not cached.

```ts
import { CacheHTTPInterceptor, HTTP } from '@ndigo/http';

const cache = new CacheHTTPInterceptor({
    defaultTTL: 60_000,
    cacheCredentialed: true, // opt in; partition by the active principal
    partitionKey: () => 'principal-id',
});

const api = HTTP.create({ baseURL: '/api', interceptors: [cache] });
await api.get('/public', { credentials: 'omit' }); // safe to cache without opt-in
cache.delete('/api/public'); // or cache.clear() on logout
```

## 6. Errors: `ResponseError`

Failures **resolve**, they do not throw: `request()` and the verb helpers
return a `Response` that may be a `ResponseError` value (both an `Error` and a
`Response`). Only an interceptor whose `postError` hook throws can make the
call reject. Check the result:

- **The server answered** with a non-2xx status: either a plain `Response`
  (`!response.ok`), or — when the error interceptors are installed
  (`NotOKHTTPInterceptor`, `ResponseClassHTTPInterceptor`,
  `ErrorNormalizationHTTPInterceptor`) — a `ResponseError` whose `status` is
  real and `transport` is `false`.
- **Caller abort** (`signal` abort in the fetch phase or during a retry
  backoff): `ResponseError` with `aborted === true` and `isAbortError(result)`
  (`isTransportError(result)` is `false`). The call **resolves** with this
  outcome — it does not reject — and the underlying abort reason is on
  `cause`. Aborts are never retried; a timeout produced by
  `TimeoutHTTPInterceptor` is a `408` response instead.
- **No response at all** (dead host, refused connection, DNS failure):
  `ResponseError` with `transport === true`. `status` is a placeholder `418` /
  `I'm a teapot` and must not be classified as a server answer. The
  underlying failure is on `cause`.

```ts
import { isAbortError, isTransportError, ResponseError } from '@ndigo/http';

const response = await client.get('/health');
if (isAbortError(response)) {
    // caller cancelled: leave the current view as-is
} else if (isTransportError(response)) {
    // unreachable: report 'unavailable', not 'degraded'
} else if (response instanceof ResponseError) {
    // the server answered: response.status is real
} else if (!response.ok) {
    // a plain non-2xx response (no error interceptor installed)
}
```

`isTransportError(value)` narrows to the network-failure case without reading
the placeholder status, and `isAbortError(value)` / `ResponseError.aborted`
identify caller aborts. Layers that wrap the client (a service client) may
reject instead of resolving.

## See also

- Generated API: run `pnpm doc:api` for `@ndigo/http`;
  the full symbol surface is on the package README.
  the body transform pipeline.
- Related: [Caching](./caching.md) (client `memoize`),
  [Resilience & Retries](./method-interception-and-resilience.md) (retry/circuit-breaker policies),
  [Integration Testing](./testing.md) (`@ndigo/test` exercises HTTP-boundary behavior).

[Back to guides](./README.md)
