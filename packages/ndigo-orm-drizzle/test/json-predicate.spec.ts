/**
 */
import '@tsmetadata/polyfill';

import { describe, test, expect, vi } from 'vitest';
import {
    column,
    entity as entityDecorator,
    generatedColumn,
    primaryColumn,
    DEFAULT_MAX_PAGE_SIZE,
    type JSONScalar,
    type QueryPredicate,
} from '@ndigo/orm';

// Spec-side type wrapper; runtime-identical to the production `entity` decorator.
const entity = entityDecorator as unknown as (tableName?: string) => ClassDecorator;
import { DrizzleDataSource } from '../src/drizzle-data-source';
import { DrizzleEntityManager } from '../src/drizzle-entity-manager';
import { DrizzleRepository } from '../src/drizzle-repository';

@entity('tagged_incidents')
class TaggedIncident {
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

async function createRepository(): Promise<{
    repository: DrizzleRepository<TaggedIncident, number>;
    dataSource: DrizzleDataSource;
}> {
    const dataSource = new DrizzleDataSource({ url: ':memory:' });
    await dataSource.init([TaggedIncident]);
    const repository = new DrizzleRepository(TaggedIncident, new DrizzleEntityManager(dataSource));
    return { repository, dataSource };
}

async function titlesFor(repository: DrizzleRepository<TaggedIncident, number>, value: JSONScalar): Promise<string[]> {
    const page = await repository.findPage({
        page: 1,
        size: 20,
        sort: [{ property: 'id' }],
        where: [{ property: 'tags', operator: 'jsonArrayContains', value }],
    });
    return page.content.map((incident) => incident.title);
}

describe('DrizzleRepository JSON array predicates', () => {
    test('filters in SQL before ordering and pagination and reports filtered totals', async () => {
        const { repository, dataSource } = await createRepository();
        await repository.save(new TaggedIncident('alpha', ['incident', 'urgent']));
        await repository.save(new TaggedIncident('beta', ['other']));
        await repository.save(new TaggedIncident('gamma', ['incident']));
        await repository.save(new TaggedIncident('delta', ['incident', 'resolved']));

        const execute = vi.spyOn(dataSource.client, 'execute');
        const first = await repository.findPage({
            page: 1,
            size: 2,
            sort: [{ property: 'id', direction: 'desc' }],
            where: [{ property: 'tags', operator: 'jsonArrayContains', value: 'incident' }],
        });

        expect(first.content.map((incident) => incident.title)).toEqual(['delta', 'gamma']);
        expect(first.totalElements).toBe(3);
        expect(first.totalPages).toBe(2);
        const pageQuery = execute.mock.calls[0];
        expect(pageQuery?.[0]).toContain('json_each("tag_list")');
        expect(pageQuery?.[0]).toContain('WHERE CASE WHEN json_valid("tag_list")');
        expect(pageQuery?.[0]).toContain('"e0"."value" = ?');
        expect(pageQuery?.[0]).not.toContain("'incident'");
        expect(pageQuery?.[1]).toEqual(['incident']);

        const second = await repository.findPage({
            page: 2,
            size: 2,
            sort: [{ property: 'id', direction: 'desc' }],
            where: [{ property: 'tags', operator: 'jsonArrayContains', value: 'incident' }],
        });
        expect(second.content.map((incident) => incident.title)).toEqual(['alpha']);
        expect(second.totalElements).toBe(3);
    });

    test('matches JSON scalar types without cross-type coercion', async () => {
        const { repository } = await createRepository();
        await repository.save(new TaggedIncident('number', [1, 2.5]));
        await repository.save(new TaggedIncident('string', ['1']));
        await repository.save(new TaggedIncident('boolean', [true, false]));
        await repository.save(new TaggedIncident('null', [null]));
        await repository.save(new TaggedIncident('object', [{ tag: '1' }]));

        expect(await titlesFor(repository, 1)).toEqual(['number']);
        expect(await titlesFor(repository, 2.5)).toEqual(['number']);
        expect(await titlesFor(repository, '1')).toEqual(['string']);
        expect(await titlesFor(repository, true)).toEqual(['boolean']);
        expect(await titlesFor(repository, false)).toEqual(['boolean']);
        expect(await titlesFor(repository, null)).toEqual(['null']);
        expect(await titlesFor(repository, 'missing')).toEqual([]);
    });

    test('skips malformed and non-array JSON values in SQL', async () => {
        const { repository, dataSource } = await createRepository();
        await repository.save(new TaggedIncident('valid', ['incident']));
        const malformedRows: Array<[string, string]> = [
            ['malformed', 'not-json'],
            ['object', '{"tag":"incident"}'],
            ['string', '"incident"'],
            ['null', 'null'],
        ];
        await dataSource.client.batch(
            malformedRows.map(([title, raw]) => ({
                sql: `INSERT INTO "tagged_incidents" ("title", "tag_list") VALUES (?, ?)`,
                args: [title, raw],
            }))
        );

        const page = await repository.findPage({
            page: 1,
            size: 10,
            where: [{ property: 'tags', operator: 'jsonArrayContains', value: 'incident' }],
        });
        expect(page.content.map((incident) => incident.title)).toEqual(['valid']);
        expect(page.totalElements).toBe(1);
    });

    test('combines predicates with AND and treats an empty where as no filter', async () => {
        const { repository } = await createRepository();
        await repository.save(new TaggedIncident('both', ['a', 'b']));
        await repository.save(new TaggedIncident('only-a', ['a']));

        const both = await repository.findPage({
            page: 1,
            size: 10,
            sort: [{ property: 'id' }],
            where: [
                { property: 'tags', operator: 'jsonArrayContains', value: 'a' },
                { property: 'tags', operator: 'jsonArrayContains', value: 'b' },
            ],
        });
        expect(both.content.map((incident) => incident.title)).toEqual(['both']);
        expect(both.totalElements).toBe(1);

        const all = await repository.findPage({ page: 1, size: 10, sort: [{ property: 'id' }], where: [] });
        expect(all.content.map((incident) => incident.title)).toEqual(['both', 'only-a']);
        expect(all.totalElements).toBe(2);
    });

    test('validates predicates before any SQL runs', async () => {
        const { repository, dataSource } = await createRepository();
        await repository.save(new TaggedIncident('x', ['a']));
        const execute = vi.spyOn(dataSource.client, 'execute');

        await expect(
            repository.findPage({
                page: 1,
                size: 1,
                where: [{ property: 'tags" OR 1=1 --', operator: 'jsonArrayContains', value: 'a' }],
            })
        ).rejects.toThrow(/unknown predicate property/);
        await expect(
            repository.findPage({
                page: 1,
                size: 1,
                where: [{ property: 'title', operator: 'jsonArrayContains', value: 'a' }],
            })
        ).rejects.toThrow('property "title" is not a json column');
        await expect(
            repository.findPage({
                page: 1,
                size: 1,
                where: [{ property: 'tags', operator: 'jsonEquals', value: 'a' } as unknown as QueryPredicate],
            })
        ).rejects.toThrow('unsupported operator "jsonEquals"');
        await expect(
            repository.findPage({
                page: 1,
                size: 1,
                where: [{ property: 'tags', operator: 'jsonArrayContains', value: ['a'] } as unknown as QueryPredicate],
            })
        ).rejects.toThrow('value must be a JSON scalar');
        await expect(
            repository.findPage({
                page: 1,
                size: 1,
                where: 'not-an-array' as unknown as QueryPredicate[],
            })
        ).rejects.toThrow('where must be an array of query predicates');
        expect(execute).not.toHaveBeenCalled();
    });

    test('returns every match including one beyond the default page cap', async () => {
        const { repository, dataSource } = await createRepository();
        const total = DEFAULT_MAX_PAGE_SIZE + 5;
        const chunkSize = 250;
        for (let start = 0; start < total; start += chunkSize) {
            const count = Math.min(chunkSize, total - start);
            const statements = Array.from({ length: count }, (_, offset) => {
                const index = start + offset;
                const tags = index === total - 1 || index % 250 === 0 ? ['needle'] : ['filler'];
                return {
                    sql: `INSERT INTO "tagged_incidents" ("title", "tag_list") VALUES (?, ?)`,
                    args: [`row-${index}`, JSON.stringify(tags)],
                };
            });
            // oxlint-disable-next-line no-await-in-loop -- chunked inserts stay sequential on the shared libSQL connection; one oversized batch is avoided.
            await dataSource.client.batch(statements);
        }

        const page = await repository.findPage({
            page: 1,
            size: 10,
            sort: [{ property: 'id' }],
            where: [{ property: 'tags', operator: 'jsonArrayContains', value: 'needle' }],
        });

        expect(page.content.map((incident) => incident.title)).toEqual([
            'row-0',
            'row-250',
            'row-500',
            'row-750',
            'row-1000',
            `row-${total - 1}`,
        ]);
        expect(page.content[page.content.length - 1]?.id as number).toBeGreaterThan(DEFAULT_MAX_PAGE_SIZE);
        expect(page.totalElements).toBe(6);
        expect(page.totalPages).toBe(1);
    });
});
