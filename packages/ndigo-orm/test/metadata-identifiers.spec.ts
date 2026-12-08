/**
 */
import { describe, test, expect } from 'vitest';
import { column, entity, index, primaryColumn } from '../src/decorators';
import { getEntityMetadata, isEntity } from '../src/metadata';

describe('entity metadata identifier validation', () => {
    test('accepts conventional identifiers', () => {
        @entity('petclinic_vets')
        class Vet {
            @primaryColumn() id!: number;
            @column({ name: 'first_name' }) firstName!: string;
        }

        const meta = getEntityMetadata(Vet);
        expect(meta.entityName).toBe('petclinic_vets');
        expect(meta.columns.map((columnMeta) => columnMeta.columnName)).toContain('first_name');
    });

    test('falls back to the class name when @entity carries no name', () => {
        @entity()
        class CustomProducts {
            @primaryColumn() id!: number;
        }

        expect(getEntityMetadata(CustomProducts).entityName).toBe('CustomProducts');
    });

    test('rejects an entity table name carrying SQL syntax', () => {
        expect(() => {
            @entity('users"; DROP TABLE x; --')
            class Evil {
                @primaryColumn() id!: number;
            }
            getEntityMetadata(Evil);
        }).toThrow(/not a valid SQL identifier/);
    });

    test('rejects a column name carrying a quote', () => {
        expect(() => {
            @entity('things')
            class Thing {
                @primaryColumn() id!: number;
                @column({ name: 'na"me' }) named!: string;
            }
            getEntityMetadata(Thing);
        }).toThrow(/column name for field 'named'/);
    });

    test('rejects an empty identifier and a leading digit', () => {
        expect(() => {
            @entity('')
            class Empty {
                @primaryColumn() id!: number;
            }
            getEntityMetadata(Empty);
        }).toThrow(/entity table name ""/);

        expect(() => {
            @entity('9lives')
            class Cats {
                @primaryColumn() id!: number;
            }
            getEntityMetadata(Cats);
        }).toThrow(/entity table name "9lives"/);
    });

    test('rejects an index name carrying SQL syntax and an index on a non-column field', () => {
        expect(() => {
            @entity('things')
            class Thing {
                @primaryColumn() id!: number;
                @index('na"me_idx') @column() name!: string;
            }
            getEntityMetadata(Thing);
        }).toThrow(/index name for column 'name'/);

        expect(() => {
            @entity('things')
            class Orphan {
                @primaryColumn() id!: number;
                @index() notAColumn!: string;
            }
            getEntityMetadata(Orphan);
        }).toThrow(/@index field 'notAColumn' is not a declared @column/);
    });

    test('metadata resolution is cached and revalidates nothing after a success', () => {
        @entity('cached_items')
        class CachedItem {
            @primaryColumn() id!: number;
        }

        const first = getEntityMetadata(CachedItem);
        const second = getEntityMetadata(CachedItem);
        expect(second).toBe(first);
        expect(isEntity(CachedItem)).toBe(true);
    });
});
