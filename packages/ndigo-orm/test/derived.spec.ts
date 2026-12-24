/**
 * `@derived()`: computed, non-persisted fields that serialize into JSON.
 */
import '@tsmetadata/polyfill';
import { describe, expect, test } from 'vitest';
import { appendMetadata } from '@ndigo/core';
import { column, derived, entity as entityDecorator, generatedColumn, primaryColumn } from '../src/decorators';
import { DERIVED_FIELDS_METADATA_KEY } from '../src/_constants';

// Spec-side type wrapper; runtime-identical to the production `entity` decorator.
const entity = entityDecorator as unknown as (tableName?: string) => ClassDecorator;
import { getEntityMetadata } from '../src/metadata';
import { InMemoryDataSource } from '../src/data-source';
import { InMemoryEntityManager } from '../src/entity-manager';
import { InMemoryRepository } from '../src/repository';
import { JSONView } from '@ndigo/view';

@entity('incidents')
class Incident {
    @generatedColumn()
    @primaryColumn()
    id: number | undefined;

    @column()
    title: string;

    @column({ name: 'archived_at', type: 'datetime', nullable: true })
    archivedAt: Date | null;

    @derived()
    get archived(): boolean {
        return this.archivedAt !== null;
    }

    constructor(title: string, archivedAt: Date | null = null) {
        this.title = title;
        this.archivedAt = archivedAt;
    }
}

describe('@derived', () => {
    test('JSON.stringify includes the getter as an own enumerable property (no toJSON needed)', () => {
        const active = new Incident('active', null);
        const archived = new Incident('archived', new Date('2026-01-15T00:00:00.000Z'));

        expect(JSON.parse(JSON.stringify(active))).toEqual({
            archived: false,
            title: 'active',
            archivedAt: null,
        });
        expect(JSON.parse(JSON.stringify(archived))).toMatchObject({
            archived: true,
            title: 'archived',
            archivedAt: '2026-01-15T00:00:00.000Z',
        });
        // The derived value is live, not frozen at construction.
        const later = new Incident('later', null);
        expect(JSON.parse(JSON.stringify(later)).archived).toBe(false);
        later.archivedAt = new Date('2026-02-01T00:00:00.000Z');
        expect(JSON.parse(JSON.stringify(later)).archived).toBe(true);
    });

    test('the derived field is metadata, never a column', () => {
        const meta = getEntityMetadata(Incident);

        expect(meta.derivedFields).toEqual(['archived']);
        expect(meta.columns.map((column) => column.fieldName)).toEqual(['id', 'title', 'archivedAt']);
    });

    test('round-trips through the repository and serializes the derived field', () => {
        const repository = new InMemoryRepository(Incident, new InMemoryEntityManager(new InMemoryDataSource()));
        repository.save(new Incident('active', null));
        repository.save(new Incident('old', new Date('2026-01-15T00:00:00.000Z')));

        const loaded = repository.findAll();
        expect(loaded.map((incident) => JSON.parse(JSON.stringify(incident)).archived)).toEqual([false, true]);
    });

    test('JSONView renders the derived field without a toJSON()', async () => {
        const repository = new InMemoryRepository(Incident, new InMemoryEntityManager(new InMemoryDataSource()));
        repository.save(new Incident('old', new Date('2026-01-15T00:00:00.000Z')));
        const [incident] = repository.findAll();

        const { body } = await new JSONView().renderTo(incident, {} as never);

        expect(JSON.parse(String(body))).toMatchObject({
            title: 'old',
            archivedAt: '2026-01-15T00:00:00.000Z',
            archived: true,
        });
    });

    test('rejects a derived field that collides with a declared column', () => {
        class Colliding {
            @column()
            archived = true;
        }
        const metadata = (Colliding as unknown as { [Symbol.metadata]: Record<string, unknown> })[Symbol.metadata];
        appendMetadata(metadata, DERIVED_FIELDS_METADATA_KEY, 'archived');

        expect(() => getEntityMetadata(Colliding)).toThrow("derived field 'archived' collides with a declared column");
    });

    test('throws when applied to a non-getter', () => {
        expect(() =>
            derived()(
                undefined as never,
                {
                    kind: 'field',
                    name: 'x',
                    metadata: {},
                } as unknown as ClassGetterDecoratorContext
            )
        ).toThrow('@derived can only be applied to a getter');
    });
});
