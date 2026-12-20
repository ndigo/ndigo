# Ndigo ORM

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

## API

The full API is at `api/` (generated; run `pnpm doc:api`). Primary exports live in
[`src/index.ts`](src/index.ts);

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

### Filtered JSON-array pages

`PageRequest.where` carries typed predicates applied before ordering, slicing,
and totals in both in-memory and Drizzle-backed repositories. A
`jsonArrayContains` predicate matches a JSON scalar member of a declared
`type: 'json'` column with JSON type identity, so matches anywhere in the table
are returned rather than only those in the first page:

```typescript
import type { PageRequest } from '@ndigo/orm';

const request: PageRequest = {
    page: 1,
    size: 20,
    where: [{ property: 'tags', operator: 'jsonArrayContains', value: 'incident' }],
};
```

Targets must be declared `json` columns and operands must be JSON scalars
(string, finite number, boolean, or `null`); invalid predicates fail loud
before any query runs. `where` carries JSON-array predicates only; scalar
equality filters (a foreign key, a status) belong to a repository derived query
(`DrizzleDerivedQueryRepository.derive` in `@ndigo/orm-drizzle`), which keeps
the filter, ordering, and limit in SQL.

## Development

```bash
pnpm --filter @ndigo/orm build:lib
pnpm --filter @ndigo/orm test
```

## Contributing

See [CONTRIBUTING.md](../../CONTRIBUTING.md).

## License

[ISC](../../LICENSE)
