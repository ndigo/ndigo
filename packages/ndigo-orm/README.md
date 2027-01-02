# @ndigo/orm

> Repository and data mapper persistence abstractions for Ndigo — entities, columns, constraints, and Zod schema derivation backed by in-memory or SQL adapters.

Ndigo ORM provides repository and data mapper persistence abstractions for Ndigo. Entities map through `@entity`, `@column`, `@primaryColumn`, and `@generatedColumn` to a `DataSource`/`EntityManager`/`Repository`/`UnitOfWork` object graph, backed by in-memory implementations (`InMemoryDataSource`, `InMemoryEntityManager`, `InMemoryRepository`, `InMemoryUnitOfWork`) intended for development and testing workflows.

## Installation

```bash
pnpm add @ndigo/orm
```

Prerequisites for every Ndigo package: Node.js ≥26 and pnpm ≥12.

## Getting Started

```typescript
import {
    AbstractRepository,
    InMemoryDataSource,
    InMemoryEntityManager,
    entity,
    column,
    generatedColumn,
    primaryColumn,
} from '@ndigo/orm';

@entity('users')
class User {
    @primaryColumn()
    @generatedColumn()
    id?: number;

    @column()
    name: string;

    constructor(name: string) {
        this.name = name;
    }
}

class UserRepository extends AbstractRepository<User, number> {
    constructor(entityManager: InMemoryEntityManager) {
        super(User, entityManager);
    }
}

const dataSource = new InMemoryDataSource();
dataSource.init();

const entityManager = new InMemoryEntityManager(dataSource);
const users = new UserRepository(entityManager);

const user = users.save(new User('Ada Lovelace'));
const loaded = users.findById(user.id as number);
```

## Usage

Column metadata — including an optional `@column({ schema })` constraint — derives Zod schemas. `insertSchemaForEntity` yields the _writable_ shape (primary/generated columns omitted; nullable/untyped optional) for request body validation:

```typescript
import { entity, column } from '@ndigo/orm';
import { z } from 'zod';

@entity('notes')
export class Note {
    @column({ type: 'varchar', schema: z.string().min(1) })
    title!: string;
}
```

```typescript
import { insertSchemaForEntity } from '@ndigo/orm';
import { validatedBody } from '@ndigo/dispatcher';

// @parameters({ data: validatedBody(insertSchemaForEntity(Note)) })
```

Unvalidated create bodies are rejected with a 422 problem document carrying the structured issues; the same schema family drives Drizzle table + select schemas via `@ndigo/orm-drizzle`. Guide: [`docs/guides/request-validation.md`](../../docs/guides/request-validation.md).

DDL facts ride the decorators too: `@column({ unique: true })` marks a
column UNIQUE and `@index(name?)` declares a single-column index (default
name `<table>_<column>_idx`). Both are consumed by the migration projector
(`@ndigo/orm-drizzle`) — queries and the in-memory backend ignore them.

### Entity fixture factories

An entity is a plain class, so a new column breaks every hand-built test
literal. Keep one factory per entity with defaults, and override only the
fields a test asserts:

```ts
import { column, entity, generatedColumn, primaryColumn } from '@ndigo/orm';

@entity('users')
class User {
    @generatedColumn()
    @primaryColumn()
    id!: number;

    @column()
    name!: string;

    @column({ type: 'text', nullable: true })
    bio?: string | null;
}

function buildUser(overrides: Partial<User> = {}): User {
    return Object.assign(new User(), { id: 1, name: 'Test User', bio: null }, overrides);
}

const user = buildUser({ name: 'Ada Lovelace' });
```

Adding a column updates `buildUser` once; existing tests keep compiling and
pick up the new field's default.

### Client-safe query contracts

Import `@ndigo/orm/contracts` (a browser-safe subpath with no decorators,
metadata, repositories, or data sources) to define one shared search/query
contract for both the server and browser. Put the contract in a pure module
that imports only `zod` and the subpath — server entities/controllers and
browser code import that module, so enums, limits, and validation messages
stay in one place without pulling `@ndigo/orm` or entity modules into the
bundle:

```ts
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
    maxPageSize: 100,
});

const query = incidentQuery.parse({ status: 'open', page: '2', sort: 'createdAt:asc' });
console.log(query.page, query.size, query.filters.status, query.sort);
```

`incidentQuery.schema` is the Zod schema (for example passed to
`validatedQuery`); `parse` returns `{ page, size, sort, filters }` where the
page fields are compatible with a repository `PageRequest`. The contract also
exposes `maxPageSize`, `defaultPageSize`, `sortFields`, and `defaultSort`.
See [Request Validation](../../docs/guides/request-validation.md#client-safe-query-contracts-ndigoormcontracts).

## API

The full API is at [`api/`](api/README.md) (generated; run `pnpm doc:api`). Primary exports live in
[`src/index.ts`](src/index.ts).

### Asynchronous repository consumers

`AsyncRepository<T, ID>` exposes Promise-based save, lookup, relation loading,
pagination, deletion, count, and existence operations. Missing entities resolve
to `undefined`; operation errors reject.

Use `toAsyncRepository(repository)` to consume a synchronous in-memory repository
through this contract. The adapter preserves the repository receiver and turns
synchronous exceptions into rejected promises. There is no async-to-sync adapter.
`DrizzleRepository` implements the same contract directly, without changing SQL
ordering or relation-loading semantics.

Context integration: `DATA_SOURCE` token, `DataSourceAware` / `AsDataSourceAware` /
`likeDataSourceAware` mixin, and `OrmAutoConfiguration` for an in-memory default.

### Filtered pages with predicates

`PageRequest.where` carries typed predicates applied before ordering, slicing,
and totals in both in-memory and Drizzle-backed repositories, so a match
anywhere in the table is returned even beyond the first page of an unfiltered
scan.

JSON columns use `jsonArrayContains` (a JSON scalar member with JSON type
identity); every non-JSON column supports scalar operators:

| Operator               | Operand                                  | Matching                                                    |
| :--------------------- | :--------------------------------------- | :---------------------------------------------------------- |
| `eq` / `ne`            | one JSON scalar                          | equality; `null` means `IS NULL` / `IS NOT NULL`            |
| `isNull` / `isNotNull` | none                                     | SQL `NULL` presence                                         |
| `in` / `notIn`         | non-empty array of non-null JSON scalars | membership (NULL never matches, like SQL)                   |
| `contains` / `like`    | string                                   | SQL `LIKE` text match, ASCII case-insensitive, never `NULL` |

Entries combine with AND; `{ operator: 'or' | 'and', predicates: [...] }`
groups nested predicates (`title contains q OR service contains q`):

```typescript
import type { PageRequest } from '@ndigo/orm';

const request: PageRequest = {
    page: 1,
    size: 20,
    sort: [{ property: 'id', direction: 'desc' }],
    where: [
        { property: 'archivedAt', operator: 'isNull' },
        { property: 'status', operator: 'in', value: ['open', 'triaged'] },
        { property: 'tags', operator: 'jsonArrayContains', value: 'incident' },
    ],
};
```

```typescript
const search: PageRequest = {
    page: 1,
    size: 20,
    where: [
        { property: 'archivedAt', operator: 'isNull' },
        {
            operator: 'or',
            predicates: [
                { property: 'title', operator: 'contains', value: 'outage' },
                { property: 'owner', operator: 'like', value: 'Ada%' },
            ],
        },
    ],
};
```

`contains` escapes `%`/`_` in the operand and wraps it in `%`; `like` binds the
pattern unchanged (`\` is the escape character). Both follow SQLite's default
`LIKE`: case-insensitive for ASCII letters only.

Targets must be declared columns (JSON operators need a `type: 'json'` column,
scalar operators a non-JSON one) and operands must match the operator; invalid
predicates fail loud before any query runs. Derived queries accept `null` as an
equality argument too: `findByArchivedAt(null)` compiles to `IS NULL`.

### Derived fields in JSON

A computed getter marked `@derived()` is included in `JSON.stringify`/`JSONView`
output without a hand-written `toJSON()`. It is never a column: the database
projection skips it and entity metadata lists it under `derivedFields`.

```typescript
import { column, derived, entity } from '@ndigo/orm';

@entity('incidents')
class Incident {
    @column({ type: 'datetime', nullable: true })
    archivedAt: Date | null = null;

    @derived()
    get archived(): boolean {
        return this.archivedAt !== null;
    }
}

JSON.stringify(new Incident()); // {"archived":false,"archivedAt":null}
```

A nullable column needs an explicit value on new entities and in typed fixtures
(`archivedAt: Date | null = null`); `insertSchemaForEntity` already makes it
optional for request bodies.

## Development

```bash
pnpm --filter @ndigo/orm build:lib
pnpm --filter @ndigo/orm test
```

## Contributing

See [CONTRIBUTING.md](../../CONTRIBUTING.md).

## License

[ISC](../../LICENSE)
