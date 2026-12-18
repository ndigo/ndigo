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
import { validateQueryPredicates, matchesQueryPredicates, type QueryPredicate } from '../src/query-predicate';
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
});
