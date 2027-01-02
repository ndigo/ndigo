# @ndigo/http

> Fetch-based HTTP client for Ndigo — interceptor system, body transforms, and a type-safe HTTP vocabulary.

An HTTP client for Ndigo built on the Fetch API, with a flexible interceptor system, body transforms, and type-safe HTTP vocabulary.

## Installation

```bash
pnpm add @ndigo/http
```

Prerequisites for every Ndigo package: Node.js ≥26 and pnpm ≥12.

## Getting Started

### Static factory (standalone)

```ts
import { HTTP } from '@ndigo/http';

const api = HTTP.create({
    baseURL: 'https://api.example.com/',
    headers: { 'Content-Type': 'application/json' },
});

const res = await api.request('/users/42', { method: 'GET' });
```

## Usage

### Interceptors and transforms

```ts
import { HTTP, TimeoutHTTPInterceptor, ContentTypeHTTPInterceptor } from '@ndigo/http';

const api = HTTP.create({
    baseURL: 'https://api.example.com/',
    interceptors: [new TimeoutHTTPInterceptor(5000), new ContentTypeHTTPInterceptor()],
});
```

## API

The full API is at [`api/`](api/README.md) (generated; run `pnpm doc:api`). Primary exports live in
[`src/index.ts`](src/index.ts).

- **Client** — `HTTP.create(...)` static factory
- **Interceptors** — timeout, content-type, response-class, cache, trace-header (lifecycle hooks: `preInit`, `preRequest`, `postResponse`, `postError`, `postComplete`); `MappedHTTPInterceptor` matches include/exclude patterns against both the resolved URL and its pathname (path-only patterns match on any origin; absolute patterns scope by origin). `CacheHTTPInterceptor` caches 200 GET/HEAD responses with TTL/LRU/`Vary`, refuses potentially credentialed and browser same-origin cookie requests by default (`cacheCredentialed` + `partitionKey` opt in), refreshes/invalidates via `Cache-Control: no-cache`/`no-store` plus `delete`/`clear`, and falls back to the request URL when a stub response has no `url`.
- **Parsers** — `QueryString` (WHATWG `URLSearchParams` parity), `MatrixString` for path-segment parameters
- **Body transforms** — request/response transform pipelines
- **HTTP vocabulary** — status code and header constants
- **Errors** — `ResponseError` (an `Error` that is also a `Response`); `transport` / `isTransportError` distinguish "no response" (dead host, refused connection) from a real non-2xx answer, and `aborted` / `isAbortError` identify caller abort outcomes (which resolve rather than reject, including during retry backoff); `RetryHTTPInterceptor` retries transport failures by default without overloading the placeholder `418`
- **Context integration** — `HTTP_CLIENT` token and `HTTPAware` / `AsHTTPAware` /
  `likeHTTPAware` for receiving the shared `http` entry registered by the
  platform auto-configuration. `serviceClient` resolves the client from the
  context when no explicit `HTTP` is passed.

## Development

```bash
pnpm --filter @ndigo/http build:lib
pnpm --filter @ndigo/http test
```

## See Also

- [@ndigo/test](../ndigo-test/README.md) — in-process dispatch for exercising HTTP-boundary behavior
- [@ndigo/platform-web](../ndigo-platform-web/README.md) — offline queueing and fetch-credentials interceptors built on this client

## Contributing

See [CONTRIBUTING.md](../../CONTRIBUTING.md).

## License

[ISC](../../LICENSE)
