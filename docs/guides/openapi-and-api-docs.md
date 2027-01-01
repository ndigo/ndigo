# OpenAPI & API Docs

Your API documentation shouldn't drift from your code. Ndigo generates the OpenAPI spec from the same dispatch metadata that serves requests, so the spec and the behavior can never disagree. Swagger UI is served out of the box.

**Use for:** serving a generated OpenAPI spec with Swagger UI, documenting operations and responses.

**Not for:** hand-maintained API docs; the spec is generated, not authored.

The framework generates an OpenAPI 3.0.3 document from the dispatch metadata itself — the same route table and parameter maps that serve requests.

**Audience:** Node API developers · **Prerequisites:** Guides [Building a Node API](building-a-node-api.md), [Request Validation](request-validation.md), and [DTO & Conversion](dto-conversion.md) · **Reference app (monorepo only):** [apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api)

## What you'll learn

- Serve the generated spec and Swagger UI.
- Read the spec produced from dispatch metadata.
- Document operations and responses with `@apiDocs`.
- Publish response schemas without a second source of truth.
- Guard the docs endpoints on untrusted networks.

## 1. The endpoints

`swagger-ui-dist` is a **peer dependency** of `@ndigo/platform-node` (asset-only
— no module is imported), so install it explicitly when serving docs:

```bash
pnpm add swagger-ui-dist
```

Then register the docs auto-configuration alongside the platform:

```ts
const app = new ApplicationBuilder([
    NodeAutoConfiguration,
    ManagementAutoConfiguration,
    OpenAPIDocsAutoConfiguration, // ← serves the spec + Swagger UI
    AppConfiguration,
]);
```

| Endpoint                  | Serves                                                  |
| ------------------------- | ------------------------------------------------------- |
| `GET /v3/api-docs`        | The OpenAPI 3.0.3 document (JSON)                       |
| `GET /swagger-ui/`        | Swagger UI, wired to the spec URL                       |
| `GET /swagger-ui/{*file}` | UI assets (`swagger-ui-bundle.js`, `swagger-ui.css`, …) |

Both endpoints are **open by default** (same posture as `/health` +
`/metrics`); on an untrusted network pass an `accessGuard`:

```ts
class SecureDocsConfiguration extends OpenAPIDocsAutoConfiguration {
    constructor() {
        super({ accessGuard: undefined /* any RouteHandlerInterceptor */ });
    }
}
```

The guard is scoped to the docs paths — it never touches other routes.
The docs auto-configuration contributes a dedicated mapping for only these
endpoints; it does not discover or claim application controllers, so the
registration order above is safe — application routes stay on the platform
mapping and keep its full interceptor chain (session restore, auth guards,
feature gate, rate limiting, CORS).
Because the docs endpoints carry no `@authenticated`/`@authorized`
metadata, a metadata-driven guard such as `AuthRouteGuard` (which derives
every requirement from handler metadata) would always permit them — use an
_unconditional_ guard that checks the request itself (a token-presence or
token-adapter guard) to actually require authentication.
Paths, the info block, servers, and per-route filters are options:

```ts
new OpenAPIDocsAutoConfiguration({
    path: '/api-docs', // spec URL
    uiPath: '/swagger-ui/', // UI URL
    title: 'Todo API',
    version: '1.4.2',
    description: 'The public Todo API',
    servers: ['https://api.example.com'],
    excludePaths: ['/health', '/metrics'],
    include: (_mapping, handlerMethod) => handlerMethod.method !== 'internalOnly',
});
```

## 2. What the spec contains

For every public handler method the generator emits an operation with:

- **Path + method** — from the route mapping: `:name` → `{name}`. A greedy
  `{*name}` capture (`/downloads/{*file}`) has no OpenAPI path-template
  spelling, so it becomes `/downloads/{file}` with a required `string` path
  parameter named `file`. The parameter carries `x-ndigo-greedy: true` and a
  description stating it matches zero or more path segments including `/`;
  the operation carries `x-ndigo-routePattern: "/downloads/{*file}"` so the
  literal framework route stays recoverable. A path template variable with no
  matching extractor is synthesized as a required path parameter — the spec
  declares every `{name}` the path uses.
- **Parameters** — from `@parameters`: `queryValue`/`pathVariable`/
  `headerValue`/`cookieValue` map to the matching OpenAPI locations; path
  parameters are always required; `required`/`defaultValue` follow the
  extractor. Declaring `pathVariable('file')` on a greedy route keeps its
  schema and still receives `x-ndigo-greedy: true`.
- **Request bodies** — `validatedBody` / `validatedBy` carry the **Zod
  schema** onto the parameter (the seam), and the generator renders it
  via zod's own `toJSONSchema`:

```ts
   @postMapping('/notes')
   @parameters({ data: validatedBody(insertSchemaForEntity(Note)) })
   create(data: Record<string, unknown>) { … }
```

produces `requestBody.content['application/json'].schema` with
`properties.title`, `required: ['title']`, `minLength: 1`, … — constraints
declared once on the entity, documented automatically. Recursive schemas
(zod's cycle `$ref`s) are hoisted into `components.schemas` and
referenced by pointer, so every pointer in the document resolves.

- **Multipart** — `fileValue`/`requestPart` parameters become
  `multipart/form-data` parts (`type: string, format: binary` for files).
- **Framework conditions with no OpenAPI equivalent** are preserved as
  `x-ndigo-*` extensions (e.g. `x-ndigo-matrixParams: ['color=red']`) instead
  of silently dropped. Every generated operation also carries
  `x-ndigo-handler: { class, method }`, and an explicit
  `@routeMapping({ name })` appears as `x-ndigo-mappingName`.
- **Conditioned variants sharing one path + method.** OpenAPI allows only one
  operation per path + method, so colliding mappings are grouped instead of
  dropped: the first registered mapping is the path item's operation and the
  other variants are listed in its `x-ndigo-variants` array, each a full
  operation object (`operationId`, parameters, request body, responses,
  `x-ndigo-handler`, `x-ndigo-mappingName` when declared, and its own
  `x-ndigo-queryParams` / `x-ndigo-matrixParams`). Identical re-registrations
  (overlapping mappings detecting the same controller twice) still deduplicate;
  distinct condition variants never collapse. Default `operationId`s remain
  unique within a group (`<method>-<path>` for the first, suffixed with the
  handler method for later variants without an explicit `@apiDocs({ operationId })`).
  `ndigo inspect --json` carries the same `name`/`queryParams`/`matrixParams`
  details in mapping rows, and `ndigo routes --json` lists explicitly named
  variants with their route condition metadata.

### Schema projection rules

Bound schemas are embedded through Zod's native `toJSONSchema`, so they must
be **JSON-Schema-representable**. Request-side schemas (request bodies,
parameters, multipart parts) convert from the schema's **input** type;
`@apiDocs({ responses })` schemas convert from the **output** type:

- Zod `.default()` and coerced fields stay optional on the request side —
  the client may omit them. The output type keeps them `required`: a handler
  always returns a defaulted field.
- A `.transform()` on a request schema projects from its input side. Keep
  `.transform()` and `z.custom()` out of **response** schemas, and bare
  `z.transform(...)` (no input schema) out of everything: Zod cannot project
  their output; generation fails with an error naming the route, handler,
  and schema site — e.g.
  `GET /api/report (ReportController.report) response 200 schema` — plus
  Zod's reason (`Transforms cannot be represented in JSON Schema`). When a
  transform is needed, `.pipe()` it into an explicit `z.object` contract or
  convert in the handler/service (see
  [DTO & Conversion](dto-conversion.md)).
- Declare document-visible bounds with `.min()`, `.max()`, `.length()`, or
  `.regex()` rather than only `.refine()`/`.superRefine()`: refinements are
  runtime-only and do not project into the emitted schema, while the JSON
  Schema keywords (`minimum`, `maxLength`, `maxItems`, `pattern`, …) do.
  Refinements may still enforce business rules, but they are invisible to the
  OpenAPI document.
- **Unknown-key strictness is runtime-only.** `z.object` strips unknown keys
  by default; `.strict()` rejects them at parse time. Under Zod 4 `.strict()`
  is deprecated in favour of `z.strictObject(shape)` (which takes a shape, so
  re-spread `derived.shape` when tightening an entity-derived schema). See the
  DTO guide's request-contract notes for the typed `pick`/`partial`/`extend`
  composition.

The rules apply to request bodies, parameters, multipart parts, and
`@apiDocs({ responses })` schemas alike.

**Methodless mappings are omitted without warning.** A mapping without an HTTP
method (`@requestMapping` with no `method`, such as a `/mcp` catch-all) has no
OpenAPI operation to belong to, so `pnpm openapi` and `/v3/api-docs` drop it.
It still dispatches every method and appears in `ndigo inspect` (a mapping row
without `httpMethods`) and `ndigo routes` (e.g. class `@requestMapping('/mcp')`
plus method `@requestMapping('/')` → `mcp.index`). Add explicit per-method
mappings when the endpoint must be documented.

Excluded by design: methodless catch-alls, `@privateMapping` routes, and
`@apiDocs({ hidden: true })` handlers. The docs endpoints are excluded via
a **private access-condition marker** — dispatch never evaluates access
conditions, so the marker is documentation-of-exclusion only: it keeps the
spec from self-referencing and changes nothing about live dispatch.

> **Disclosure scope:** the spec documents the route table, not the
> protection posture. Routes gated only **in-handler** (no access
> condition — e.g. the demo's `/api/config/secrets`, `/notes` and
> `/drizzle/notes`, where the handler checks the Bearer token itself) still
> appear in the **anonymous** spec, complete with their `authorization`
> header parameters. Options:
>
> - `@apiDocs({ hidden: true })` on the handler — omit the operation from
>   the spec entirely (right for endpoints sensitive enough not to be
>   discoverable at all);
> - deploy the docs behind an `accessGuard` — the whole spec becomes
>   private, but is not redacted. The demo demonstrates this: it registers
>   `SecureDocsConfiguration` ([apps/05-ndigo-api/src/secure-docs-configuration.ts](https://github.com/ndigo/ndigo/blob/main/apps/05-ndigo-api/src/secure-docs-configuration.ts)),
>   whose guard accepts only an `Authorization: Bearer <token>` that
>   resolves through the same `lookupPrincipal` check the protected
>   handlers apply, so anonymous `/v3/api-docs` and `/swagger-ui/` are 401.
>
> Guarding the docs still leaves the in-handler routes' shapes discoverable
> to anyone with the demo token — pair the guard with `@apiDocs({hidden:true})`
> per endpoint when the route structure itself is sensitive.

## 3. `@apiDocs` — optional documentation metadata

Routes document themselves without any extra code; add `@apiDocs` when you
want richer operations:

```ts
@getMapping('/reports')
@parameters({ from: queryValue('from') })
@apiDocs({
   summary: 'List reports',
   description: 'Paged report feed; returned newest first.',
   tags: ['reports'],
   operationId: 'listReports',
   deprecated: true,
   responses: { '200': reportPageSchema, '404': { description: 'Not found' } },
   security: ['bearerAuth'],
})
list(from: string | undefined) { … }
```

`hidden: true` drops the operation from the spec entirely.

### Cache policy

Declare an endpoint's validator/cache headers with
`@apiDocs({ cachePolicy })`. The policy is emitted on the operation as the
`x-ndigo-cachePolicy` extension and is also carried onto `ndigo inspect` /
`ndigo routes --json` route and mapping rows — one source for tests and tools
instead of prose:

```ts
@getMapping('/incidents')
@apiDocs({
    cachePolicy: {
        etag: true,
        cacheControl: 'private, max-age=0, must-revalidate',
        vary: ['Cookie'],
    },
})
list() { … }
```

`etag: true` documents that responses carry an `ETag` and support
`If-None-Match` → `304`; `cacheControl` is the `Cache-Control` header value;
`vary` lists the `Vary` field names. The fields are optional and descriptive:
the handler or response view (`ConditionalJSONView`, `conditionalGet`) still
sets the actual headers. Pair it with a `'304'` entry in `responses` when the
spec should document the bodyless revalidation response.

### Responses

Without `responses`, every operation documents the default
`200: { description: 'OK' }`. Declaring `responses` **replaces** that
default — the handler's own set is authoritative, so an endpoint that only
returns `202` does not advertise a `200` it never produces. Declare `'200'`
yourself to keep it. Each entry is either a bare zod schema (shorthand for
`{ description: 'OK', schema }`) or `{ description?, schema? }`; schemas
render through the same zod → JSON Schema seam as request bodies.

The generator never invokes the handler, so it cannot see that a method
returns `ResponseEntity.created(…)` (201) or `ResponseEntity.noContent()`
(204) — TypeScript return types are erased at runtime. Declare anything other
than 200 yourself:

```ts
@postMapping('/incidents')
@apiDocs({ responses: { '201': { description: 'Created', schema: incidentSchema } } })
create(data: InsertIncident) {
    return ResponseEntity.created(…);
}

@deleteMapping('/incidents/:id')
@apiDocs({ responses: { '204': { description: 'Deleted' } } }) // no body: description only
remove(id: string) { … }
```

Multipart uploads follow the same rule: declare `@apiDocs({ responses: { '201': … } })` for a
created upload, and declare the file part `{ required: true }`
(`fileValue('files', { required: true })`) so both `requestBody.required` and the schema's
`required` list name it.

**Array responses** use the element schema with `.array()` — the generator
embeds the element's JSON Schema under `type: array` / `items`:

```ts
@getMapping('/incidents')
@apiDocs({ summary: 'List incidents', responses: { '200': incidentResponseSchema.array() } })
list() { … }

// equivalent object form when a description is wanted:
@apiDocs({ responses: { '200': { description: 'Active incidents', schema: incidentResponseSchema.array() } } })
```

**Negotiated / multi-media-type responses.** `@apiDocs({ responses })`
supports **one JSON schema per status**, always rendered under
`content['application/json']` — there is no per-media-type map today. A
content-negotiated endpoint (for example `GET /incidents/export` returning
JSON, CSV, or TOON via `ModelAndView`/`ResponseEntity` according to `Accept`)
therefore cannot declare all of its arms. Do not attach a JSON schema to a
non-JSON representation: describe the negotiation in `description` and either
declare the JSON arm's schema when JSON is the canonical contract, or leave
the schema out when the representation varies:

```ts
@getMapping('/incidents/export')
@apiDocs({
    summary: 'Export incidents',
    responses: {
        '200': {
            description: 'Incident export — JSON (default), CSV, or TOON per Accept; JSON body is Incident[]',
            schema: incidentResponseSchema.array(), // JSON arm only
        },
    },
})
export() { … }

// Representation-varying without a single schema:
@apiDocs({ responses: { '200': { description: 'CSV or TOON per Accept (no JSON schema)' } } })
```

**Response timestamp contracts** validate stored values: `z.iso.datetime()`
rejects numeric offsets (`+02:00`), so if storage can hold offset-bearing
timestamps from older imports, align the response schema with the normalized
UTC form after backfilling — or widen it to `{ offset: true }` until then
otherwise read conversion fails with a `ZodError` (500). See
[DTO & Conversion](dto-conversion.md) for the normalization recipe.

### Security

Authenticated operations can carry OpenAPI security requirements. Declare
the named schemes once on the generator, then reference them per operation:

```ts
const doc = new OpenAPISpecGenerator().generate(tables, {
    securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
    },
    security: ['bearerAuth'], // document-level default
});

@getMapping('/me')
@apiDocs({ security: ['bearerAuth'] })
me() { … }

@getMapping('/public')
@apiDocs({ security: [] }) // explicitly anonymous — overrides the default
open() { … }
```

`@apiDocs({ security })` overrides the document-level default for that
operation; omitting it inherits the default; an empty array documents an
explicitly anonymous operation. (The `OpenAPIDocsAutoConfiguration` wiring
currently forwards `title`/`version`/`description`/`servers`/`excludePaths`/
`include` only — pass `securitySchemes`/`security` through
`OpenAPISpecGenerator.generate` directly, or extend the auto-configuration
options, until it forwards them.)

## 4. Scope notes

- **Spec generation is library-level**: `OpenAPISpecGenerator` in
  `@ndigo/openapi` takes any `getHandlerMethods`-providing mapping and
  returns the document — use it for offline CI generation or serving under a
  custom route without the auto-configuration.
- **The docs mapping is deliberately narrow**: it holds only the three docs
  routes, never discovered application handlers. It therefore cannot shadow
  the platform mapping regardless of where `OpenAPIDocsAutoConfiguration` is
  registered in the configuration list.
- **Typed-client generation** is deferred (post-1.0): feed the served
  document to the ecosystem generators (openapi-generator, openapi-typescript).
- **Response schemas** are not inferred (the framework keeps no return-type
  metadata); declare them with `@apiDocs({ responses })`, otherwise the
  operation documents `200 OK`. The
  [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457.html) `application/problem+json` error
  envelope as a `default` response is a recorded follow-up.
- **Assets are local** — no CDN; Swagger UI is served from
  `swagger-ui-dist` with the platform's static-file machinery (ETag,
  conditional GET, cache headers).

## See also

- [DTO & Conversion](dto-conversion.md) — response schemas
- [Authentication & Sessions](authentication-and-sessions.md) — guarding the docs endpoints
- [`@ndigo/openapi`](../../packages/ndigo-openapi/README.md) — the generator surface
- [OpenAPI Specification](https://spec.openapis.org/oas/latest.html) — the document Ndigo generates
- [JSON Schema](https://json-schema.org/) — the schema vocabulary behind the generated document
