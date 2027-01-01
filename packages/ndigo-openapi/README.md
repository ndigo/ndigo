# @ndigo/openapi

> OpenAPI 3.0.3 documentation for Ndigo apps — spec generation from dispatch metadata plus Swagger UI.

The spec is derived from the **same metadata that serves requests** — route
tables, resolved parameter lists, and the Zod schemas `validatedBy` carries —
so it cannot drift from behavior. No comments, no second source of truth.
Serving (spec JSON + Swagger UI) lands in `@ndigo/platform-node` as
`OpenAPIDocsAutoConfiguration`; this package stays platform-agnostic.

## Installation

```bash
pnpm add @ndigo/openapi      # generator + decorator (any platform)
# Node apps also register the serving auto-configuration:
pnpm add @ndigo/platform-node
pnpm add swagger-ui-dist    # peer dependency of @ndigo/platform-node (UI assets)
```

Prerequisites for every Ndigo package: Node.js ≥26 and pnpm ≥12.

## Getting Started

```ts
import { ApplicationBuilder } from '@ndigo/boot';
import { NodeAutoConfiguration, OpenAPIDocsAutoConfiguration } from '@ndigo/platform-node';
import { AppConfiguration } from './app-configuration'; // your application's configuration entry

const app = new ApplicationBuilder([
    NodeAutoConfiguration,
    OpenAPIDocsAutoConfiguration, // GET /v3/api-docs + GET /swagger-ui/
    AppConfiguration,
]);
```

Every public handler method on the dispatcher's route tables is documented
automatically:

- path + HTTP method from the route mapping (`:name` → `{name}`),
- query/path/header/cookie parameters from `@parameters`,
- request bodies from `validatedBody`/`validatedBy` — the Zod schema is
  rendered with zod's own `toJSONSchema`,
- multipart parts from `fileValue`/`requestPart`,
- matrix/query route conditions preserved as `x-ndigo-*` extensions,
- handler identity (`x-ndigo-handler`), explicit mapping names
  (`x-ndigo-mappingName`), and colliding conditioned variants preserved in
  `x-ndigo-variants` instead of dropped.

### Schema projection rules

Bound Zod schemas are embedded through zod's native `toJSONSchema`, so they
must be JSON-Schema-representable: `.transform()` and `z.custom()` fail
generation with an error naming the route, handler, and schema site. Use
`.min()`/`.max()`/`.regex()` for bounds that should appear in the document —
`.refine()` enforces at runtime but does not project into the schema. See
the [OpenAPI & API Docs guide](../../docs/guides/openapi-and-api-docs.md#schema-projection-rules).

## Usage

### Enriching operations

```ts
import { apiDocs } from '@ndigo/openapi';
import { getMapping } from '@ndigo/dispatcher';

class ReportsController {
    @getMapping('/reports')
    @apiDocs({ summary: 'List reports', tags: ['reports'], operationId: 'listReports' })
    list() {
        /* … */
    }
}
```

`hidden: true` drops an operation from the spec; `summary`, `description`,
`tags`, `operationId`, and `deprecated` flow through as standard OpenAPI
fields. `responses` documents per-status schemas — a bare Zod schema is
shorthand for `{ description: 'OK', schema }`. Declaring `responses`
**replaces** the implicit `200: { description: 'OK' }` (declare `'200'`
yourself to keep it). `security` lists the scheme names the operation
requires, overriding the document-level default; an empty array marks the
operation explicitly anonymous. `cachePolicy` declares the ETag/
`Cache-Control`/`Vary` contract and is emitted as `x-ndigo-cachePolicy` and
carried into `ndigo inspect` / `ndigo routes --json` metadata; it describes the
policy only — the handler or response view still writes the headers:

```ts
import { apiDocs } from '@ndigo/openapi';
import { getMapping } from '@ndigo/dispatcher';

class ReportsController {
    @getMapping('/reports')
    @apiDocs({
        cachePolicy: {
            etag: true,
            cacheControl: 'private, max-age=0, must-revalidate',
            vary: ['Cookie'],
        },
    })
    list() {
        // handle the request
    }
}
```

Security schemes are declared once on the generator, then referenced by name:

```ts
new OpenAPISpecGenerator().generate(tables, {
    securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
    security: ['bearerAuth'], // document-level default; per-operation @apiDocs({ security }) overrides it
});
```

(The `OpenAPIDocsAutoConfiguration` serving options do not yet forward
`securitySchemes`/`security` — use the library-level `generate` for those.)

### Serving options

`OpenAPIDocsAutoConfiguration` (constructor options, subclass pattern):

| Option                          | Default                     | Purpose                              |
| ------------------------------- | --------------------------- | ------------------------------------ |
| `enabled`                       | `true`                      | Kill switch for serving              |
| `path`                          | `/v3/api-docs`              | Spec URL                             |
| `uiPath`                        | `/swagger-ui/`              | Swagger UI URL                       |
| `title`/`version`/`description` | `'API'`/`'0.0.0'` / omitted | `info` block                         |
| `servers`                       | omitted                     | Static `servers` array               |
| `accessGuard`                   | omitted                     | Interceptor scoped to the docs paths |
| `include`                       | all public                  | Per-handler filter                   |
| `excludePaths`                  | `[]`                        | Path denylist                        |

Docs endpoints are open by default (the `/health`+`/metrics` posture) — wire
`accessGuard` on untrusted networks (see the [Package Documentation](../../docs/guides/package-documentation.md) standard's guard section). The guard should check the
request itself: the docs controllers carry no `@authenticated`/`@authorized`
metadata, so a metadata-driven guard always permits these endpoints.

### Scope

- **Typed-client generation**: deferred — feed the served document to
  ecosystem generators.
- **Response schemas**: not inferred from return types; an operation without
  `@apiDocs({ responses })` documents `200 OK`, and a declared set replaces
  that default.
- **UI assets**: local (`swagger-ui-dist` through the platform's static-file
  machinery, no CDN).

## API

The full API is at [`api/`](api/README.md) (generated; run `pnpm doc:api`). Primary exports live in
[`src/index.ts`](src/index.ts).

- `OpenAPISpecGenerator` — mappings → `OpenAPIDocument` (library-level)
- `@apiDocs(metadata)` / `getApiDocs(target, method)` — documentation metadata
- `OpenAPIDocument` + companions — the generated document type model
- `RouteMappingTable` — the structural `getHandlerMethods()` contract

## Development

```bash
pnpm --filter @ndigo/openapi build:lib
pnpm --filter @ndigo/openapi test
```

## See Also

- [OpenAPI & API Docs](../../docs/guides/openapi-and-api-docs.md)
- [@ndigo/platform-node](../ndigo-platform-node/README.md) — hosts `OpenAPIDocsAutoConfiguration` (serving; the platform owns bytes + headers)

## Contributing

See [CONTRIBUTING.md](../../CONTRIBUTING.md).

## License

[ISC](../../LICENSE)
