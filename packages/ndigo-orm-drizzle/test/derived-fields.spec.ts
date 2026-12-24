/**
 * `@derived()` on entities materialized through Drizzle: the own getter is
 * defined at construction, so loaded rows serialize their derived fields.
 */
import '@tsmetadata/polyfill';
import { expect, test } from 'vitest';
import { column, derived, entity as entityDecorator, generatedColumn, primaryColumn } from '@ndigo/orm';

// Spec-side type wrapper; runtime-identical to the production `entity` decorator.
const entity = entityDecorator as unknown as (tableName?: string) => ClassDecorator;
import { DrizzleDataSource } from '../src/drizzle-data-source';
import { DrizzleEntityManager } from '../src/drizzle-entity-manager';
import { DrizzleRepository } from '../src/drizzle-repository';

@entity('derived_incidents')
class DerivedIncident {
    @generatedColumn()
    @primaryColumn()
    id: number | undefined;

    @column({ name: 'archived_at', type: 'datetime', nullable: true })
    archivedAt: Date | null = null;

    @derived()
    get archived(): boolean {
        return this.archivedAt !== null;
    }
}

test('a Drizzle-loaded entity serializes its derived getter', async () => {
    const dataSource = new DrizzleDataSource({ url: ':memory:' });
    await dataSource.init([DerivedIncident]);
    const repository = new DrizzleRepository(DerivedIncident, new DrizzleEntityManager(dataSource));

    await repository.save(Object.assign(new DerivedIncident(), { archivedAt: new Date('2026-01-15T00:00:00.000Z') }));
    const loaded = await repository.findAll();

    expect(JSON.parse(JSON.stringify(loaded[0]))).toMatchObject({
        archivedAt: '2026-01-15T00:00:00.000Z',
        archived: true,
    });
});
