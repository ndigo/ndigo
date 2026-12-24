/**
 */
import '@tsmetadata/polyfill';

import { describe, expect, it } from 'vitest';
import { InMemoryDataSource } from '../src/data-source';
import { column, entity as entityDecorator, generatedColumn, primaryColumn } from '../src/decorators';
import { InMemoryEntityManager } from '../src/entity-manager';

// Spec-side type wrapper; runtime-identical to the production `entity` decorator.
const entity = entityDecorator as unknown as (tableName?: string) => ClassDecorator;
import { getEntityMetadata } from '../src/metadata';
import {
    collectPredicateProperties,
    matchesQueryPredicates,
    validateQueryPredicates,
    type QueryPredicate,
} from '../src/query-predicate';
import { InMemoryRepository } from '../src/repository';
import type { JSONScalar } from '../src/json-scalar';

@entity('tagged_notes')
class TaggedNote {
    @generatedColumn()
    @primaryColumn()
    id: number | undefined;

    @column()
    title: string;

    @column({ name: 'tag_list', type: 'json' })
    tags: unknown[];

    constructor(title: string, tags: unknown[]) {
        this.title = title;
        this.tags = tags;
    }
}

function createRepository(): InMemoryRepository<TaggedNote, number> {
    return new InMemoryRepository(TaggedNote, new InMemoryEntityManager(new InMemoryDataSource()));
}

function titlesFor(repository: InMemoryRepository<TaggedNote, number>, value: JSONScalar): string[] {
    return repository
        .findPage({
            page: 1,
            size: 20,
            sort: [{ property: 'id' }],
            where: [{ property: 'tags', operator: 'jsonArrayContains', value }],
        })
        .content.map((note) => note.title);
}

describe('InMemoryRepository JSON array predicates', () => {
    it('filters before paging and computes totals over matching rows', () => {
        const repository = createRepository();
        repository.save(new TaggedNote('alpha', ['incident', 'urgent']));
        repository.save(new TaggedNote('beta', ['other']));
        repository.save(new TaggedNote('gamma', ['incident', 'resolved']));
        repository.save(new TaggedNote('delta', ['filler']));

        const first = repository.findPage({
            page: 1,
            size: 1,
            sort: [{ property: 'id' }],
            where: [{ property: 'tags', operator: 'jsonArrayContains', value: 'incident' }],
        });

        expect(first.content.map((note) => note.title)).toEqual(['alpha']);
        expect(first.totalElements).toBe(2);
        expect(first.totalPages).toBe(2);

        const second = repository.findPage({
            page: 2,
            size: 1,
            sort: [{ property: 'id' }],
            where: [{ property: 'tags', operator: 'jsonArrayContains', value: 'incident' }],
        });

        expect(second.content.map((note) => note.title)).toEqual(['gamma']);
    });

    it('matches JSON scalar types without cross-type coercion', () => {
        const repository = createRepository();
        repository.save(new TaggedNote('number', [1, 2.5]));
        repository.save(new TaggedNote('string', ['1']));
        repository.save(new TaggedNote('boolean', [true, false]));
        repository.save(new TaggedNote('null', [null]));
        repository.save(new TaggedNote('object', [{ tag: '1' }]));

        expect(titlesFor(repository, 1)).toEqual(['number']);
        expect(titlesFor(repository, 2.5)).toEqual(['number']);
        expect(titlesFor(repository, '1')).toEqual(['string']);
        expect(titlesFor(repository, true)).toEqual(['boolean']);
        expect(titlesFor(repository, false)).toEqual(['boolean']);
        expect(titlesFor(repository, null)).toEqual(['null']);
        expect(titlesFor(repository, 'missing')).toEqual([]);
    });

    it('treats non-array JSON column values as non-matching', () => {
        const repository = createRepository();
        repository.save(new TaggedNote('object', { tag: 'incident' } as unknown as unknown[]));
        repository.save(new TaggedNote('string', 'incident' as unknown as unknown[]));
        repository.save(new TaggedNote('null', null as unknown as unknown[]));
        repository.save(new TaggedNote('array', ['incident']));

        expect(titlesFor(repository, 'incident')).toEqual(['array']);
    });

    it('combines predicates with AND and treats an empty where as no filter', () => {
        const repository = createRepository();
        repository.save(new TaggedNote('both', ['a', 'b']));
        repository.save(new TaggedNote('only-a', ['a']));

        const both = repository.findPage({
            page: 1,
            size: 10,
            sort: [{ property: 'id' }],
            where: [
                { property: 'tags', operator: 'jsonArrayContains', value: 'a' },
                { property: 'tags', operator: 'jsonArrayContains', value: 'b' },
            ],
        });
        expect(both.content.map((note) => note.title)).toEqual(['both']);
        expect(both.totalElements).toBe(1);

        const all = repository.findPage({ page: 1, size: 10, sort: [{ property: 'id' }], where: [] });
        expect(all.content.map((note) => note.title)).toEqual(['both', 'only-a']);
        expect(all.totalElements).toBe(2);
    });
});

describe('validateQueryPredicates', () => {
    const columns = getEntityMetadata(TaggedNote).columns;

    it('accepts valid JSON array predicates for declared json columns', () => {
        expect(() =>
            validateQueryPredicates(
                [
                    { property: 'tags', operator: 'jsonArrayContains', value: 'incident' },
                    { property: 'tags', operator: 'jsonArrayContains', value: 1 },
                    { property: 'tags', operator: 'jsonArrayContains', value: true },
                    { property: 'tags', operator: 'jsonArrayContains', value: null },
                ],
                columns
            )
        ).not.toThrow();
        expect(() => validateQueryPredicates(undefined, columns)).not.toThrow();
    });

    it('rejects malformed where arrays and predicate objects', () => {
        expect(() => validateQueryPredicates({ property: 'tags' } as unknown as QueryPredicate[], columns)).toThrow(
            'where must be an array of query predicates'
        );
        expect(() => validateQueryPredicates([null as unknown as QueryPredicate], columns)).toThrow(
            'where[0] must be a query predicate object'
        );
    });

    it('rejects unknown properties, non-json columns, and unsupported operators', () => {
        expect(() =>
            validateQueryPredicates([{ property: 'missing', operator: 'jsonArrayContains', value: 'x' }], columns)
        ).toThrow('unknown predicate property "missing"');

        expect(() =>
            validateQueryPredicates([{ property: 'title', operator: 'jsonArrayContains', value: 'x' }], columns)
        ).toThrow('property "title" is not a json column');

        expect(() =>
            validateQueryPredicates(
                [{ property: 'tags', operator: 'jsonEquals', value: 'x' } as unknown as QueryPredicate],
                columns
            )
        ).toThrow('unsupported operator "jsonEquals"');
    });

    it('rejects non-scalar and non-finite values', () => {
        for (const value of [undefined, Number.NaN, Number.POSITIVE_INFINITY, ['x'], { x: 1 }, 1n]) {
            const bad = { property: 'tags', operator: 'jsonArrayContains', value } as unknown as QueryPredicate;
            expect(() => validateQueryPredicates([bad], columns)).toThrow('value must be a JSON scalar');
        }
    });

    it('matches validated predicates directly for in-memory evaluation', () => {
        const predicate: QueryPredicate = {
            property: 'tags',
            operator: 'jsonArrayContains',
            value: 'incident',
        };

        expect(matchesQueryPredicates({ tags: ['incident'] }, [predicate])).toBe(true);
        expect(matchesQueryPredicates({ tags: 'incident' }, [predicate])).toBe(false);
    });

    it('accepts scalar operators for non-json columns and rejects wrong families', () => {
        expect(() =>
            validateQueryPredicates(
                [
                    { property: 'title', operator: 'eq', value: 'alpha' },
                    { property: 'title', operator: 'ne', value: 'beta' },
                    { property: 'title', operator: 'isNull' },
                    { property: 'title', operator: 'isNotNull' },
                    { property: 'title', operator: 'in', value: ['a', 'b'] },
                    { property: 'title', operator: 'notIn', value: [1, true] },
                ],
                columns
            )
        ).not.toThrow();

        expect(() =>
            validateQueryPredicates([{ property: 'title', operator: 'eq', value: null }], columns)
        ).not.toThrow();

        expect(() => validateQueryPredicates([{ property: 'tags', operator: 'isNull' }], columns)).toThrow(
            'is a json column — use the "jsonArrayContains" operator'
        );

        expect(() =>
            validateQueryPredicates(
                [{ property: 'title', operator: 'isNull', value: null } as unknown as QueryPredicate],
                columns
            )
        ).toThrow('must not carry a value');

        expect(() => validateQueryPredicates([{ property: 'title', operator: 'in', value: [] }], columns)).toThrow(
            'requires a non-empty array'
        );

        expect(() =>
            validateQueryPredicates([{ property: 'title', operator: 'in', value: ['a', null] }], columns)
        ).toThrow('only non-null JSON scalars');
    });
});

@entity('scalar_notes')
class ScalarNote {
    @generatedColumn()
    @primaryColumn()
    id: number | undefined;

    @column()
    status: string;

    @column({ name: 'archived_at', type: 'datetime', nullable: true })
    archivedAt: Date | null;

    constructor(status: string, archivedAt: Date | null = null) {
        this.status = status;
        this.archivedAt = archivedAt;
    }
}

describe('InMemoryRepository scalar predicates', () => {
    function createScalarRepository(): InMemoryRepository<ScalarNote, number> {
        return new InMemoryRepository(ScalarNote, new InMemoryEntityManager(new InMemoryDataSource()));
    }

    function seed(): InMemoryRepository<ScalarNote, number> {
        const repository = createScalarRepository();
        repository.save(new ScalarNote('open', null));
        repository.save(new ScalarNote('triaged', null));
        repository.save(new ScalarNote('open', new Date('2026-01-15T00:00:00.000Z')));
        repository.save(new ScalarNote('closed', new Date('2026-02-15T00:00:00.000Z')));
        return repository;
    }

    it('filters NULL rows in memory before paging', () => {
        const repository = seed();

        const active = repository.findPage({
            page: 1,
            size: 10,
            sort: [{ property: 'id' }],
            where: [{ property: 'archivedAt', operator: 'isNull' }],
        });

        expect(active.content.map((note) => note.status)).toEqual(['open', 'triaged']);
        expect(active.totalElements).toBe(2);

        const archived = repository.findPage({
            page: 1,
            size: 10,
            sort: [{ property: 'id' }],
            where: [{ property: 'archivedAt', operator: 'isNotNull' }],
        });
        expect(archived.content.map((note) => note.status)).toEqual(['open', 'closed']);
    });

    it('supports eq, ne, in, and notIn on scalar columns and combines with AND', () => {
        const repository = seed();

        const open = repository.findPage({
            page: 1,
            size: 10,
            sort: [{ property: 'id' }],
            where: [
                { property: 'status', operator: 'eq', value: 'open' },
                { property: 'archivedAt', operator: 'isNull' },
            ],
        });
        expect(open.content.map((note) => note.id)).toEqual([1]);

        const notClosed = repository.findPage({
            page: 1,
            size: 10,
            sort: [{ property: 'id' }],
            where: [{ property: 'status', operator: 'ne', value: 'closed' }],
        });
        expect(notClosed.content.map((note) => note.status)).toEqual(['open', 'triaged', 'open']);

        const included = repository.findPage({
            page: 1,
            size: 10,
            sort: [{ property: 'id' }],
            where: [{ property: 'status', operator: 'in', value: ['triaged', 'closed'] }],
        });
        expect(included.content.map((note) => note.status)).toEqual(['triaged', 'closed']);

        const excluded = repository.findPage({
            page: 1,
            size: 10,
            sort: [{ property: 'id' }],
            where: [{ property: 'status', operator: 'notIn', value: ['triaged', 'closed'] }],
        });
        expect(excluded.content.map((note) => note.status)).toEqual(['open', 'open']);
    });

    it('eq/ne with null behave like isNull/isNotNull, and null never matches in/notIn', () => {
        const repository = seed();

        const eqNull = repository.findPage({
            page: 1,
            size: 10,
            sort: [{ property: 'id' }],
            where: [{ property: 'archivedAt', operator: 'eq', value: null }],
        });
        expect(eqNull.content.map((note) => note.status)).toEqual(['open', 'triaged']);

        const neNull = repository.findPage({
            page: 1,
            size: 10,
            sort: [{ property: 'id' }],
            where: [{ property: 'archivedAt', operator: 'ne', value: null }],
        });
        expect(neNull.content.map((note) => note.status)).toEqual(['open', 'closed']);

        const notInNull = repository.findPage({
            page: 1,
            size: 10,
            sort: [{ property: 'id' }],
            where: [{ property: 'archivedAt', operator: 'notIn', value: ['2026-01-15T00:00:00.000Z'] }],
        });
        // NULL never matches NOT IN (SQL semantics).
        expect(notInNull.content.map((note) => note.status)).toEqual(['closed']);
    });

    it('compares a stored Date against its ISO string operand', () => {
        const repository = seed();

        const dated = repository.findPage({
            page: 1,
            size: 10,
            sort: [{ property: 'id' }],
            where: [{ property: 'archivedAt', operator: 'eq', value: '2026-01-15T00:00:00.000Z' }],
        });

        expect(dated.content.map((note) => note.status)).toEqual(['open']);
        expect(dated.content[0]?.archivedAt).toBeInstanceOf(Date);
    });

    it('a derived query with a null argument matches NULL rows', () => {
        const em = new InMemoryEntityManager(new InMemoryDataSource());
        const repository = new InMemoryRepository(ScalarNote, em);
        repository.save(new ScalarNote('open', null));
        repository.save(new ScalarNote('archived', new Date('2026-01-15T00:00:00.000Z')));

        // findByArchivedAt(null) → SQL IS NULL
        expect(repository.derive('findByArchivedAt', [null]).map((note) => note.status)).toEqual(['open']);
    });
});

@entity('search_notes')
class SearchNote {
    @generatedColumn()
    @primaryColumn()
    id: number | undefined;

    @column()
    title: string;

    @column()
    owner: string;

    @column({ name: 'archived_at', type: 'datetime', nullable: true })
    archivedAt: Date | null;

    constructor(title: string, owner: string, archivedAt: Date | null = null) {
        this.title = title;
        this.owner = owner;
        this.archivedAt = archivedAt;
    }
}

describe('InMemoryRepository text search and composite predicates', () => {
    function createSearchRepository(): InMemoryRepository<SearchNote, number> {
        return new InMemoryRepository(SearchNote, new InMemoryEntityManager(new InMemoryDataSource()));
    }

    function seedSearch(): InMemoryRepository<SearchNote, number> {
        const repository = createSearchRepository();
        repository.save(new SearchNote('Database OUTAGE in eu-west', 'Ada', null));
        repository.save(new SearchNote('Billing incident', 'Outage Team', null));
        repository.save(new SearchNote('Archived outage', 'Grace', new Date('2026-01-15T00:00:00.000Z')));
        repository.save(new SearchNote('50% off campaign', 'Ada', null));
        return repository;
    }

    it('contains matches a literal substring case-insensitively (ASCII) and ORs across columns', () => {
        const repository = seedSearch();

        const page = repository.findPage({
            page: 1,
            size: 10,
            sort: [{ property: 'id' }],
            where: [
                { property: 'archivedAt', operator: 'isNull' },
                {
                    operator: 'or',
                    predicates: [
                        { property: 'title', operator: 'contains', value: 'outage' },
                        { property: 'owner', operator: 'contains', value: 'outage' },
                    ],
                },
            ],
        });

        // Archived row excluded by the top-level AND; both columns searched with OR.
        expect(page.content.map((note) => note.title)).toEqual(['Database OUTAGE in eu-west', 'Billing incident']);
        expect(page.totalElements).toBe(2);
        expect(page.totalPages).toBe(1);
    });

    it('contains escapes LIKE wildcards in the operand', () => {
        const repository = seedSearch();

        const percent = repository.findPage({
            page: 1,
            size: 10,
            where: [{ property: 'title', operator: 'contains', value: '50%' }],
        });
        expect(percent.content.map((note) => note.title)).toEqual(['50% off campaign']);

        const underscore = repository.findPage({
            page: 1,
            size: 10,
            where: [{ property: 'title', operator: 'contains', value: '50_off' }],
        });
        expect(underscore.content).toEqual([]);
    });

    it('like takes an SQL LIKE pattern with % and _ wildcards and backslash escaping', () => {
        const repository = seedSearch();

        const byPrefix = repository.findPage({
            page: 1,
            size: 10,
            sort: [{ property: 'id' }],
            where: [{ property: 'title', operator: 'like', value: 'Database%' }],
        });
        expect(byPrefix.content.map((note) => note.title)).toEqual(['Database OUTAGE in eu-west']);

        const oneChar = repository.findPage({
            page: 1,
            size: 10,
            sort: [{ property: 'id' }],
            where: [{ property: 'title', operator: 'like', value: '50\\% off%' }],
        });
        expect(oneChar.content.map((note) => note.title)).toEqual(['50% off campaign']);
    });

    it('contains/like never match NULL columns and nested and/or composes', () => {
        const repository = createSearchRepository();
        repository.save(new SearchNote('x', 'y', null));
        const [saved] = repository.findAll();
        if (!saved) throw new Error('expected a saved row');
        // Directly null out the title to model a NULL column in memory.
        (saved as unknown as { title: string | null }).title = null;

        const contained = repository.findPage({
            page: 1,
            size: 10,
            where: [{ property: 'title', operator: 'contains', value: 'x' }],
        });
        expect(contained.content).toEqual([]);

        const composite = repository.findPage({
            page: 1,
            size: 10,
            where: [
                {
                    operator: 'or',
                    predicates: [
                        {
                            operator: 'and',
                            predicates: [
                                { property: 'title', operator: 'contains', value: 'x' },
                                { property: 'owner', operator: 'contains', value: 'y' },
                            ],
                        },
                        { property: 'owner', operator: 'eq', value: 'y' },
                    ],
                },
            ],
        });
        expect(composite.content).toHaveLength(1);
    });

    it('validation descends into composite predicates and requires non-empty ones', () => {
        const columns = getEntityMetadata(SearchNote).columns;

        expect(() =>
            validateQueryPredicates(
                [
                    {
                        operator: 'or',
                        predicates: [
                            { property: 'title', operator: 'contains', value: 'x' },
                            { property: 'owner', operator: 'like', value: 'A%' },
                        ],
                    },
                ],
                columns
            )
        ).not.toThrow();

        expect(() => validateQueryPredicates([{ operator: 'or', predicates: [] }], columns)).toThrow(
            'operator "or" requires a non-empty predicates array'
        );

        expect(() =>
            validateQueryPredicates(
                [
                    {
                        operator: 'and',
                        predicates: [
                            { property: 'title', operator: 'contains', value: 42 } as unknown as QueryPredicate,
                        ],
                    },
                ],
                columns
            )
        ).toThrow('where[0].predicates[0] operator "contains" requires a string value');

        expect(() =>
            validateQueryPredicates(
                [{ operator: 'or', predicates: [{ property: 'missing', operator: 'isNull' }] }],
                columns
            )
        ).toThrow('unknown predicate property "missing"');
    });

    it('collects leaf properties through composites', () => {
        expect(
            collectPredicateProperties([
                {
                    operator: 'or',
                    predicates: [
                        { property: 'title', operator: 'contains', value: 'x' },
                        {
                            operator: 'and',
                            predicates: [
                                { property: 'owner', operator: 'like', value: 'A%' },
                                { property: 'archivedAt', operator: 'isNull' },
                            ],
                        },
                    ],
                },
            ])
        ).toEqual(['title', 'owner', 'archivedAt']);
    });
});
