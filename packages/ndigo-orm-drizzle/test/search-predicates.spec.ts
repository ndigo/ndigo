/**
 * Text search (`contains`/`like`), composite AND/OR predicates, and the raw mapped
 * `repository.query(sql, params)` seam.
 */
import '@tsmetadata/polyfill';
import { describe, expect, test, vi } from 'vitest';
import { column, entity as entityDecorator, generatedColumn, primaryColumn, type QueryPredicate } from '@ndigo/orm';

// Spec-side type wrapper; runtime-identical to the production `entity` decorator.
const entity = entityDecorator as unknown as (tableName?: string) => ClassDecorator;
import { DrizzleDataSource } from '../src/drizzle-data-source';
import { DrizzleEntityManager } from '../src/drizzle-entity-manager';
import { DrizzleRepository } from '../src/drizzle-repository';

@entity('searchable_incidents')
class SearchableIncident {
    @generatedColumn()
    @primaryColumn()
    id: number | undefined;

    @column()
    title: string;

    @column()
    service: string;

    @column({ nullable: true })
    owner: string | null;

    @column({ name: 'archived_at', type: 'datetime', nullable: true })
    archivedAt: Date | null;

    @column({ name: 'tag_list', type: 'json' })
    tags: unknown[];

    constructor(
        title: string,
        service: string,
        owner: string | null,
        archivedAt: Date | null = null,
        tags: unknown[] = []
    ) {
        this.title = title;
        this.service = service;
        this.owner = owner;
        this.archivedAt = archivedAt;
        this.tags = tags;
    }
}

async function createSearchRepository(): Promise<{
    repository: DrizzleRepository<SearchableIncident, number>;
    dataSource: DrizzleDataSource;
}> {
    const dataSource = new DrizzleDataSource({ url: ':memory:' });
    await dataSource.init([SearchableIncident]);
    const repository = new DrizzleRepository(SearchableIncident, new DrizzleEntityManager(dataSource));
    await repository.save(new SearchableIncident('Database outage', 'payments', 'Ada', null, ['db']));
    await repository.save(new SearchableIncident('Billing incident', 'billing', 'Outage Team'));
    await repository.save(
        new SearchableIncident('Archived outage', 'billing', 'Grace', new Date('2026-01-15T00:00:00.000Z'))
    );
    await repository.save(new SearchableIncident('50% off campaign', 'search', 'Ada'));
    await repository.save(new SearchableIncident('Unrelated', 'search', 'Ada'));
    return { repository, dataSource };
}

/** The free-text OR predicate over title/service/owner. */
function searchAcrossColumns(term: string): QueryPredicate {
    return {
        operator: 'or',
        predicates: [
            { property: 'title', operator: 'contains', value: term },
            { property: 'service', operator: 'contains', value: term },
            { property: 'owner', operator: 'contains', value: term },
        ],
    };
}

describe('DrizzleRepository text search and composite predicates', () => {
    test('searches several columns with OR in SQL and computes filtered totals and pages', async () => {
        const { repository, dataSource } = await createSearchRepository();
        const execute = vi.spyOn(dataSource.client, 'execute');

        const first = await repository.findPage({
            page: 1,
            size: 1,
            sort: [{ property: 'id' }],
            where: [{ property: 'archivedAt', operator: 'isNull' }, searchAcrossColumns('outage')],
        });

        expect(first.content.map((incident) => incident.title)).toEqual(['Database outage']);
        expect(first.totalElements).toBe(2);
        expect(first.totalPages).toBe(2);

        const pageQuery = execute.mock.calls[0];
        expect(pageQuery?.[0]).toContain('"archived_at" IS NULL AND (');
        expect(pageQuery?.[0]).toContain('LIKE ? ESCAPE');
        expect(pageQuery?.[0]).toContain(' OR ');
        // The escaped contains patterns bind as parameters, never inline text.
        expect(pageQuery?.[0]).not.toContain('outage');
        expect(pageQuery?.[1]).toEqual(['%outage%', '%outage%', '%outage%']);

        const second = await repository.findPage({
            page: 2,
            size: 1,
            sort: [{ property: 'id' }],
            where: [{ property: 'archivedAt', operator: 'isNull' }, searchAcrossColumns('outage')],
        });
        expect(second.content.map((incident) => incident.title)).toEqual(['Billing incident']);
        expect(second.totalElements).toBe(2);
    });

    test('contains escapes LIKE wildcards in SQL while like binds the pattern unchanged', async () => {
        const { repository, dataSource } = await createSearchRepository();
        const execute = vi.spyOn(dataSource.client, 'execute');

        const percent = await repository.findPage({
            page: 1,
            size: 10,
            where: [{ property: 'title', operator: 'contains', value: '50%' }],
        });
        expect(percent.content.map((incident) => incident.title)).toEqual(['50% off campaign']);
        expect(execute.mock.calls[0]?.[1]).toEqual(['%50\\%%']);

        const likePattern = await repository.findPage({
            page: 1,
            size: 10,
            sort: [{ property: 'id' }],
            where: [{ property: 'title', operator: 'like', value: '50\\% off%' }],
        });
        expect(likePattern.content.map((incident) => incident.title)).toEqual(['50% off campaign']);
        expect(execute.mock.calls[2]?.[1]).toEqual(['50\\% off%']);
    });

    test('nested and/or groups render parenthesized SQL and combine with json predicates', async () => {
        const { repository } = await createSearchRepository();

        const page = await repository.findPage({
            page: 1,
            size: 10,
            sort: [{ property: 'id' }],
            where: [
                {
                    operator: 'or',
                    predicates: [
                        {
                            operator: 'and',
                            predicates: [
                                { property: 'service', operator: 'eq', value: 'billing' },
                                { property: 'archivedAt', operator: 'isNull' },
                            ],
                        },
                        { property: 'tags', operator: 'jsonArrayContains', value: 'db' },
                    ],
                },
            ],
        });

        expect(page.content.map((incident) => incident.title)).toEqual(['Database outage', 'Billing incident']);
        expect(page.totalElements).toBe(2);
    });

    test('like/contains never match NULL columns', async () => {
        const { repository, dataSource } = await createSearchRepository();
        await dataSource.client.execute(`UPDATE "searchable_incidents" SET "owner" = NULL WHERE "title" = 'Unrelated'`);

        const page = await repository.findPage({
            page: 1,
            size: 10,
            where: [{ property: 'owner', operator: 'contains', value: 'Ada' }],
        });

        expect(page.content.map((incident) => incident.title)).toEqual(['Database outage', '50% off campaign']);
    });

    test('repository.query runs custom SQL and maps rows onto entities', async () => {
        const { repository } = await createSearchRepository();

        const rows = await repository.query(`SELECT * FROM "searchable_incidents" WHERE "title" LIKE ? ORDER BY "id"`, [
            '%outage%',
        ]);

        expect(rows.map((incident) => incident.title)).toEqual(['Database outage', 'Archived outage']);
        // Column codecs run on the mapped rows.
        expect(rows[1]?.archivedAt).toBeInstanceOf(Date);
        expect(rows[0]?.archivedAt).toBeNull();
        expect(rows[0]?.tags).toEqual(['db']);
    });

    test('the entity manager query rejects non-entity classes', async () => {
        class NotAnEntity {}
        const dataSource = new DrizzleDataSource({ url: ':memory:' });
        const em = new DrizzleEntityManager(dataSource);

        await expect(em.query(NotAnEntity, 'SELECT 1')).rejects.toThrow('not decorated with @entity');
    });
});
