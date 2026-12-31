# DTO & Conversion

Your domain model and your API response should not be the same object. A DTO is the shape you send over the wire, and conversion is how you get from one to the other without losing type safety. Ndigo converts both leaf values and whole objects through one service, with schema-enforced projection.

**Use for:** projecting models into API shapes, converting request payloads into entities.

**Not for:** business logic or validation ([Request Validation](request-validation.md)); conversion only handles shape translation.

`ConversionService` converts any value to a target constructor (leaf, registry-backed) or a target Zod schema (shape projection).

**Audience:** Node API developers · **Prerequisites:** Guides [Building a Node API](building-a-node-api.md) and [Request Validation](request-validation.md) · **Reference app (monorepo only):** [apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api)

## What you'll learn

- Convert leaf values and whole objects with `ConversionService`.
- Derive DTO schemas from entity metadata.
- Convert request payloads into entities.
- Declare the OpenAPI response contract.
- Compose leaf and shape conversions.

## One service, two target kinds

`ConversionService` converts any value to a target **constructor** (leaf,
registry-backed) or a target **zod schema** (shape projection):

```ts
import { createConversionService } from '@ndigo/core';
import type { z } from 'zod';

const conversion = createConversionService();

const date = conversion.convert('2026-09-29', Date); // leaf: registered converter, typed Date
date.toISOString(); // works without a cast — constructor targets return T
const dto = conversion.convert(note, noteDtoSchema); // shape: typed z.infer<typeof noteDtoSchema>
const dtos = conversion.convert(notes, noteDtoSchema.array()); // arrays: the schema defines them
```

Handlers should never return persistence shapes: raw entities leak internal
columns, and decorator-affixed fields serialize unpredictably. Converting
through a DTO (data transfer object) schema is the explicit, typed answer.

Fail-fast: schema targets are `schema.parse` — a missing field, wrong type,
or failed transform throws the structured `ZodError`; a partial result never
escapes. This is deliberate: implicit best-effort copying (the reference framework
`EntryUtils`) hides drift until it reaches the client. Request-side mismatches
were already 400 via `validatedBody`; a response-side failure is a handler
bug and surfaces through the [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457.html) error path.

## Deriving DTO schemas from entities

`@ndigo/orm` derives schemas from column metadata, so the entity stays the
single source of truth:

```ts
import { schemaForEntity } from '@ndigo/orm';
import { z } from 'zod';

const noteResponseSchema = z.object({
    id: z.number(),
    title: z.string(),
    summary: z.string(),
    createdAt: z.string().nullable(),
});

const noteDtoSchema = schemaForEntity(Note)
    .pick({ id: true, title: true, body: true, createdAt: true })
    .transform(({ id, title, body, createdAt }) => ({
        id,
        title,
        summary: (body ?? '').slice(0, 80) || title,
        createdAt,
    }))
    .pipe(noteResponseSchema);
```

Two notes:

- Entity-derived schemas preserve the entity's property keys at the type
  level (`EntitySchema<T>`), so `.pick()`, `.partial()`, and `.extend()`
  compose typed request/response contracts without casts and the transform
  input is inferred from the entity's declared property types. Runtime
  columns still come from decorator metadata (insert schemas omit primary
  and generated columns at runtime).
- **Transforms are not JSON-Schema-representable** (zod's native
  `toJSONSchema` throws). Declare the transform's output as an explicit
  `z.object` contract and `.pipe` the transform into it: the documented
  schema _is_ the conversion target, and drift fails loud at `convert`.

## Request → entity (the other direction)

The validated body is already entity-shaped — instantiate and copy:

```ts
const noteInsertSchema = insertSchemaForEntity(Note);

@postMapping('/')
@parameters({ data: validatedBody(noteInsertSchema) })
async create(token: string | undefined, data: z.infer<typeof noteInsertSchema>) {
    const note = new Note();
    Object.assign(note, data); // @prePersist fills the rest
    entityManager.persist(note);
    return { note: conversionService.convert(note, noteDtoSchema) };
}
```

### Request contracts from entity schemas

`insertSchemaForEntity` is the **base** writable shape, not a finished API
contract. Three behaviors are worth knowing before exposing it on a route:

- **Nullable columns become `.nullable().optional()`** in the insert schema
  (`@column({ nullable: true })`). Both `null` and absence are accepted, even
  if the API contract should reject `null`; override the field with
  `.extend({ tags: z.array(z.string()) })` (required, non-null) or
  `.extend({ tags: z.array(z.string()).optional() })` (absent allowed, `null`
  rejected).
- **Optionality is explicit.** Use `.partial({ severity: true })` for the
  fields a create request may omit (`.partial()` without a mask makes every
  field optional). A field that needs a different schema _and_ optionality
  is easier to replace in `.extend(...)`: e.g.
  `startedAt: z.iso.datetime({ offset: true }).optional()`.
- **`z.object` strips unknown keys by default.** Add `.strict()` (or build
  with `z.strictObject(shape)`) to preserve unknown-key rejection. Under Zod 4
  `.strict()` is deprecated in favour of `z.strictObject`, but `.strict()`
  remains the concise way to tighten an already-derived `ZodObject`;
  `z.strictObject` takes a shape rather than a schema, so it needs
  `derived.shape` re-spread.

A complete strict create schema, with entity columns carrying their own
length limits:

```ts
@entity('incidents')
class Incident {
    @generatedColumn()
    @primaryColumn()
    id!: number;

    @column({ type: 'varchar', schema: z.string().trim().min(1).max(200) })
    title!: string;

    @column({ type: 'varchar', schema: z.string().trim().min(1).max(120) })
    service!: string;

    @column({ type: 'varchar', schema: z.enum(['sev1', 'sev2', 'sev3']) })
    severity!: 'sev1' | 'sev2' | 'sev3';

    @column({ type: 'json', nullable: true })
    tags?: string[] | null;

    @column({ type: 'varchar' })
    startedAt!: string; // stored as the normalized ISO string
}

export const createIncidentSchema = insertSchemaForEntity(Incident)
    .pick({ title: true, service: true, severity: true, tags: true, startedAt: true })
    .partial({ severity: true })
    .extend({
        // Override the nullable().optional() derivation: a create payload
        // requires an array and rejects null/missing.
        tags: z.array(z.string()).max(20),
        // Request accepts offset datetimes; stored form is normalized.
        startedAt: z.iso.datetime({ offset: true }).optional(),
    })
    .strict();
```

`@column({ schema })` is shared by **both** the derived request schema and
persistence: `schemaForEntity` includes the column schema, and every persisted
save (in-memory and Drizzle) runs `validateEntity` — after `@prePersist`, before
the write. Constraints declared on `@column({ schema })` therefore also apply
to server-side writes, imports, and seeds (not just HTTP requests). Put a rule
on the column when it is a domain invariant (e.g. `title` trimmed 1–200 or the
`severity` enum); keep request-only refinements (e.g. accepting offset datetime
input for `startedAt`) in the request schema.

### Response contracts and timestamp normalization

A response DTO validates **stored** values, so its timestamp schema must match
the normalized storage form, not the looser request form:

- Write-side normalization: `startedAt` in the create request above accepts
  offset datetimes (`z.iso.datetime({ offset: true })`); conversion to `Date`
  (`String → Date`, then `toISOString()` — or an explicit transform) produces
  the canonical UTC `…Z` string that is stored.
- Read-side contract: `z.iso.datetime()` (no options) rejects numeric offsets
  like `+02:00`. If a row written by an older import/migration still holds an
  offset-bearing string, converting it through a response schema that uses
  `z.iso.datetime()` throws a `ZodError` (a 500 on read) instead of rendering.
- Align the two ends: normalize legacy rows (backfill/rewrite the column) when
  deploying the strict response contract, or temporarily widen the response
  schema to `z.iso.datetime({ offset: true })` / `z.string()` until the
  backfill is complete. Keep response schemas transform-free for OpenAPI
  projection (see [OpenAPI & API Docs](openapi-and-api-docs.md)); normalize in
  the write path or handler instead. Cover the legacy-row case in a test
  fixture so a mixed-format row fails loudly in CI, not in production.

## Declaring the response contract

The same schema the conversion validates against documents the endpoint —
handler output and spec cannot drift:

```ts
@getMapping('/notes')
@apiDocs({ summary: 'List notes', responses: { '200': noteResponseSchema } })
async list(token: string | undefined) {
    return { notes: conversionService.convert(entityManager.findAll(Note), noteDtoSchema.array()) };
}
```

The generator embeds the schema via zod's native `toJSONSchema` (the
seam); bare schemas default to `description: 'OK'`, and the object
form adds a description. Operations without `responses` keep the default
`200: { description: 'OK' }`.

## Leaf and shape composition

The two target kinds compose in transforms — converters registered for
environment/config/argument binding are reachable inside schema transforms:

```ts
const schema = z.object({ at: z.string() }).transform(({ at }) => ({ at: conversionService.convert(at, Date) }));
```

Constructor targets resolve by the value's runtime source type (with the
String fallback that environment binding uses), so registered converters
serve both binding and projections.

### Resolving the shared `CONVERSION_SERVICE` entry

In Node apps `NodeAutoConfiguration` registers the shared `conversionService`
entry — zero wiring; override the entry for custom converter registries. The
token lives in `@ndigo/platform-node` (not `@ndigo/core`, which exports the
`ConversionService` type and the standalone `conversionService` singleton):

```ts
import type { ConversionService } from '@ndigo/core';
import { CONVERSION_SERVICE } from '@ndigo/platform-node';

const conversion = context.getValue<ConversionService>(CONVERSION_SERVICE);
const at = conversion.convert('2026-09-29T12:00:00Z', Date);
```

A context-aware controller (or any entry) resolves it from the injected
application context instead of importing a singleton — handy inside handlers
where only `this` is available:

```ts
import { AsApplicationContextAware } from '@ndigo/context';
import { Null, type ConversionService } from '@ndigo/core';
import { CONVERSION_SERVICE } from '@ndigo/platform-node';

class NotesController extends AsApplicationContextAware(Null) {
    #conversion(): ConversionService {
        const context = this.applicationContext;
        if (context === undefined || context === null) {
            throw new Error('NotesController used before context injection');
        }
        return context.getValue(CONVERSION_SERVICE);
    }

    @getMapping('/notes')
    @apiDocs({ summary: 'List notes', responses: { '200': noteResponseSchema.array() } })
    list() {
        return { notes: this.#conversion().convert(entityManager.findAll(Note), noteResponseSchema.array()) };
    }
}
```

Outside a Node context (browser, scripts, tests) use `createConversionService()`
or the `conversionService` singleton from `@ndigo/core` directly — same
built-ins, independent registry.

## What conversion is not

- No same-name conventions, decorators, or reflection — schema targets are
  the explicit shape, nothing implicit.
- No mapping profiles/registries — schema reuse _is_ the profile.
- Schema targets produce plain `z.infer` shapes — no class-instance targets
  (instantiate entities via `Object.assign`, above).
- No async facade — call `schema.parseAsync` directly when needed.
- Client-side reuse works out of the box (ndigo-core has no node
  dependencies) though no formal web wiring exists.

## See also

- [OpenAPI & API Docs](openapi-and-api-docs.md) — the generated spec
- [ORM & Migrations](orm-and-migrations.md) — entity metadata
