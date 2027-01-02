# Request Validation

Never trust the request. Validation runs after binding, checking that the data meets your rules before the handler executes. Ndigo combines coercive binding with Zod schemas, and can derive schemas directly from ORM entity metadata.

**Use for:** ensuring request data meets your rules before the handler runs.

**Not for:** business-rule validation that depends on database state; that belongs in the handler or service layer.

The validation pipeline: an extractor resolves and converts a value, then a Zod schema runs over it. Failures surface as a 422 problem document with structured issues.

**Audience:** Node and browser application developers · **Prerequisites:** [Argument Binding](argument-binding.md) · **Reference app (monorepo only):** [apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api), [apps/12-ndigo-petclinic](https://github.com/ndigo/ndigo/tree/main/apps/12-ndigo-petclinic)

## What you'll learn

- Wrap one extractor with `validatedBy`.
- Validate whole bodies, queries, and parameter maps.
- Derive Zod schemas from ORM entities.
- Share browser-safe query contracts without importing ORM entities.
- Read the 422 validation document.
- Keep browser and server validation on the same schema.

## The pipeline

```text
request → extractor (resolve + type-convert) → Zod schema (validatedBy) → handler
                                                    │ failure
                                                    ▼
                              ParameterConversionError → 422 problem + errors[]
```

The `convert` hook runs in every platform resolver — Node's body/query/path/
header/cookie/session resolvers, the browser BIND path, and the browser
named-value resolvers.

## 1. Basic per-field validation: `validatedBy(schema, extractor)`

Wrap any extractor with a Zod schema. On failure a
`ParameterConversionError` is thrown and flows through the error resolver
chain to a 422 with `errors[]`.

```ts
import { z } from 'zod';
import { getMapping, parameters, queryValue, validatedBy } from '@ndigo/dispatcher';

@requestMapping('/subscribe')
class SubscribeController {
    @getMapping('/')
    @parameters({ email: validatedBy(z.email(), queryValue('email')) })
    subscribe(email: string) {
        return { ok: true };
    }
}
```

The schema sees **already-coerced values**: `convertType` conversion runs
before the schema, so `z.coerce.number` on a query string works as a
second coercion stage.

## 2. Whole-body: `validatedBody(schema)`

Validate an entire parsed request body against one schema — sugar over
`validatedBy(schema, bodyValue)`.

```ts
const NoteSchema = z.object({
    title: z.string().min(1).max(140),
    body: z.string().optional(),
});

@postMapping('/')
@parameters({ note: validatedBody(NoteSchema) })
create(note: z.infer<typeof NoteSchema>) {
    // note is validated + coerced
}
```

## 3. Whole-query: `validatedQuery(schema)`

Bind the entire query object (all `route.data`) through one schema. Useful
for search/filter contracts.

```ts
const SearchSchema = z.object({
    page: z.coerce.number().min(1),
    q: z.string().max(80),
});

@parameters({ search: validatedQuery(SearchSchema) })
search(search: z.infer<typeof SearchSchema>) {
    // search.page: number, search.q: string
}
```

The second argument labels the binding, so validation failures name the
parameter in the 422 `detail` instead of an empty slot:

```ts
@parameters({ search: validatedQuery(SearchSchema, 'incident-search') })
```

```json
{
    "type": "urn:ndigo:validation-failed",
    "title": "Validation Failed",
    "status": 422,
    "detail": "Failed to convert validated parameter 'incident-search': severity: Invalid option: expected one of \"low\"|\"high\"",
    "errors": [{ "path": ["severity"], "message": "Invalid option: …", "code": "invalid_value" }]
}
```

Without a label the detail reports the bound source (`query` for
`validatedQuery`, `body` for `validatedBody`); a named extractor keeps its
own name.

**Blank form values.** A plain `<select name="severity">` with a blank "Any"
option submits `severity=`, and `parseQueryString` preserves empty values —
so the shared schema 422s on the blank enum. Wrap the schema once where the
form route binds it; the schema itself stays shared with JSON routes:

```ts
import { blankToAbsent, validatedQuery } from '@ndigo/dispatcher';

// HTML form page — GET /incidents/search?severity= (blank "Any" submits '')
@getMapping('/incidents/search')
@parameters({ search: validatedQuery(blankToAbsent(SearchSchema), 'incident-search') })
searchForm(search: z.infer<typeof SearchSchema>) { … }

// JSON route — GET /api/incidents?severity=low (absent keys are already undefined)
@getMapping('/incidents')
@parameters({ search: validatedQuery(SearchSchema) })
searchJson(search: z.infer<typeof SearchSchema>) { … }
```

`blankToAbsent` preprocesses every `''` — including nested records and blank
array elements — to `undefined` before the wrapped schema parses, so
`.optional()` and `.default()` fields behave exactly as they do when the key
is absent. The OpenAPI document is unaffected: the wrapper projects as the
wrapped schema.

### Client-safe query contracts (`@ndigo/orm/contracts`)

A search/filter contract usually needs the same enum values, size limits, and
validation schema on the server (request validation and `findPage`) and in the
browser (form validation/query state). Keep them in one **pure** module that
imports only `zod` and the browser-safe `@ndigo/orm/contracts` subpath — never
the entity module or `@ndigo/orm` root, whose decorators and metadata would be
pulled into the browser bundle:

```ts
// incident-contract.ts — imported by both the server and the browser
import { defineQueryContract } from '@ndigo/orm/contracts';
import { z } from 'zod';

export const INCIDENT_STATUSES = ['open', 'triaged', 'resolved'] as const;
export const INCIDENT_QUERY_MAX_LENGTH = 120;

export const incidentQuery = defineQueryContract({
    filters: {
        q: z.string().max(INCIDENT_QUERY_MAX_LENGTH).optional(),
        status: z.enum(INCIDENT_STATUSES).optional(),
    },
    sortFields: ['updatedAt', 'createdAt'],
    defaultSort: [{ property: 'updatedAt', direction: 'desc' }],
    defaultPageSize: 20,
    maxPageSize: 100,
});
```

`defineQueryContract` validates `page` (1-based), `size` (bounded by
`maxPageSize`), a comma-separated `sort` allowlist (`field` or `field:asc|desc`),
and the supplied `filters`, defaulting missing/null input. The schema output is
`{ page, size, sort, filters }` — a `PageRequest`-compatible page plus the
validated filters:

```ts
import { validatedQuery } from '@ndigo/dispatcher';
import { incidentQuery } from './incident-contract';

class IncidentSearchController {
    @parameters({ search: validatedQuery(incidentQuery.schema, 'incident-search') })
    search(search: ReturnType<typeof incidentQuery.parse>) {
        const { filters, ...pageRequest } = search; // pageRequest is a PageRequest
        return { filters, pageRequest };
    }
}
```

The server entity and the browser import the same `INCIDENT_STATUSES`,
`INCIDENT_QUERY_MAX_LENGTH`, and `incidentQuery.schema` / `incidentQuery.parse`
from `incident-contract.ts`; the browser bundle reaches only `zod` and
`@ndigo/orm/contracts` (a browser-safe subpath with no decorators, metadata,
repositories, or data sources). `incidentQuery` also exposes `maxPageSize`,
`defaultPageSize`, `sortFields`, and `defaultSort` for UI controls.

## 4. Whole map: `validateParameters(schema, extractors)`

Apply one schema across several extractors.

```ts
@parameters(validateParameters(UserSchema, {
    user: dataBinderValue('query'),
}))
```

## 5. Entity-derived schemas: `insertSchemaForEntity`

Schemas can come from `@ndigo/orm` entity metadata instead of being written
by hand — one declaration drives the column, the DB table (via
`@ndigo/orm-drizzle`), and the wire validation.

```ts
import { column } from '@ndigo/orm';

@entity('notes')
export class Note {
    @generatedColumn()
    @primaryColumn()
    id!: number;

    @column({ type: 'varchar', schema: z.string().min(1) })
    title!: string;

    @column({ type: 'text', nullable: true })
    body!: string;
}
```

Derive the _writable_ shape (w/o primary/generated columns; nullable/untyped
optional) and validate the body:

```ts
import { insertSchemaForEntity } from '@ndigo/orm';

@postMapping('/')
@parameters({ data: validatedBody(insertSchemaForEntity(Note)) })
create(data: Record<string, unknown>) { … }
```

A `POST` with `{ title: '' }` now yields:

```json
{
    "type": "urn:ndigo:validation-failed",
    "title": "Validation Failed",
    "status": 422,
    "detail": "title: Too small: expected string to have >=1 characters",
    "errors": [{ "path": ["title"], "message": "Too small: …", "code": "too_small" }]
}
```

- 400 stays reserved for **transport/binding** problems; 422 is for
  **schema (Zod) failures**.
- The full entity schema (`schemaForEntity`) is for reads/validation of
  persisted instances; always use `insertSchemaForEntity` for create bodies.

## 6. Browser parity

`validatedBy`/`validateParameters` also run on the browser pipeline — the BIND
resolver and the shared named-value resolvers invoke the same `convert`
hook, so per-field validation works in `@ndigo/platform-web` with the same
single-decorator surface. (Whole-body `validatedBody` is Node-specific:
browser request "bodies" are form/model sources.)

## See also

- Full API: [`@ndigo/dispatcher` validation helpers](/reference/api/ndigo-dispatcher/zod-validated-by/)
  (docstring includes all four usage forms) and
  [`@ndigo/orm` entity schema](/reference/api/ndigo-orm/entity-schema/).
