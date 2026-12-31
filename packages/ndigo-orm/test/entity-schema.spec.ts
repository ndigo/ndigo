/**
 */
import '@tsmetadata/polyfill';

import { z } from 'zod';
import { entity, generatedColumn, primaryColumn, column } from '../src/decorators';
import {
    baseSchemaForType,
    schemaForColumn,
    schemaForEntity,
    insertSchemaForEntity,
    validateEntity,
} from '../src/entity-schema';
import { getEntityMetadata } from '../src/metadata';

@entity()
class Product {
    @generatedColumn()
    @primaryColumn()
    id!: number;

    @column({ type: 'varchar', schema: z.string().min(2) })
    name!: string;

    @column({ type: 'int', nullable: true })
    rating!: number | null;

    @column()
    note?: unknown;
}

describe('baseSchemaForType', () => {
    test('maps int-like types to numbers', () => {
        expect(baseSchemaForType('int').safeParse(42).success).toBe(true);
        expect(baseSchemaForType('INTEGER').safeParse('42').success).toBe(false);
    });

    test('maps bool-like types to booleans', () => {
        expect(baseSchemaForType('boolean').safeParse(true).success).toBe(true);
    });

    // Token matching, not substring matching — 'point'/'interval'
    // contain 'int' but are not integer types.
    test('does not read unrelated types as int', () => {
        expect(baseSchemaForType('point').safeParse('x').success).toBe(true);
        expect(baseSchemaForType('interval').safeParse('x').success).toBe(true);
        expect(baseSchemaForType('bigint').safeParse('42').success).toBe(false);
        expect(baseSchemaForType('varchar(255)').safeParse('x').success).toBe(true);
    });

    test('maps text family to strings', () => {
        for (const type of ['varchar', 'TEXT', 'string', 'char']) {
            expect(baseSchemaForType(type).safeParse('hello').success, type).toBe(true);
            expect(baseSchemaForType(type).safeParse(42).success, type).toBe(false);
        }
    });

    test('returns unknown for unmapped types', () => {
        expect(baseSchemaForType('blob').safeParse({ anything: true }).success).toBe(true);
    });
});

describe('schemaForColumn', () => {
    test('explicit schema wins over type mapping', () => {
        const schema = schemaForColumn({ fieldName: 'f', columnName: 'f', type: 'int', schema: z.string() });
        expect(schema.safeParse('x').success).toBe(true);
        expect(schema.safeParse(1).success).toBe(false);
    });

    test('nullable allows null', () => {
        expect(
            schemaForColumn({ fieldName: 'f', columnName: 'f', type: 'int', nullable: true }).safeParse(null).success
        ).toBe(true);
        expect(schemaForColumn({ fieldName: 'f', columnName: 'f', type: 'int' }).safeParse(null).success).toBe(false);
    });

    test('untyped column is a passthrough', () => {
        expect(schemaForColumn({ fieldName: 'f', columnName: 'f' }).safeParse({}).success).toBe(true);
    });
});

describe('schemaForEntity', () => {
    test('caches one schema instance per entity class', () => {
        expect(schemaForEntity(Product)).toBe(schemaForEntity(Product));
    });

    test('a subclass gets its own cache entry', () => {
        @entity()
        class SpecialProduct extends Product {}

        expect(schemaForEntity(SpecialProduct)).not.toBe(schemaForEntity(Product));
    });

    test('derives shape from column metadata', () => {
        const schema = schemaForEntity(Product);
        expect(schema.safeParse({ id: 1, name: 'Widget', rating: 5, note: 'extra' }).success).toBe(true);
        expect(schema.safeParse({ id: 1, name: 'x', rating: 5, note: undefined }).success).toBe(false);
        expect(schema.safeParse({ id: 1, name: 'Widget', rating: '5' as unknown, note: undefined }).success).toBe(
            false
        );
    });

    test('inferred type matches z.infer', () => {
        const nameType = getEntityMetadata(Product).columns.find((c) => c.fieldName === 'name');
        expect(nameType).toBeDefined();
        // The derived shape is a plain object schema, so the entity type is inferable.
        const schema = schemaForEntity(Product);
        type ProductShape = z.infer<typeof schema>;
        const value = { id: 1, name: 'Widget', rating: 5 } as ProductShape;
        expect(value.name).toBe('Widget');
        expect(nameType?.schema).toBeDefined();
    });
});

describe('typed request-schema composition', () => {
    test('pick/partial/extend type-check and infer keys without casts', () => {
        const request = insertSchemaForEntity(Product)
            .pick({ name: true, rating: true })
            .partial({ rating: true })
            .extend({ extra: z.string() })
            .strict();

        type Request = z.infer<typeof request>;
        const value: Request = { name: 'Widget', extra: 'x' };
        expect(value.name).toBe('Widget');
        expect(value.extra).toBe('x');

        expect(request.safeParse({ name: 'Widget', extra: 'x' }).success).toBe(true);
        expect(request.safeParse({ name: 'Widget', extra: 'x', unknownKey: 1 }).success).toBe(false);
    });

    test('schemaForEntity preserves keys for pick()', () => {
        const picked = schemaForEntity(Product).pick({ name: true });
        expect(picked.safeParse({ name: 'Widget' }).success).toBe(true);
        expect(picked.safeParse({ name: 'Widget', rating: 4 }).success).toBe(true);
    });
});

describe('insertSchemaForEntity', () => {
    test('caches one schema instance per entity class', () => {
        expect(insertSchemaForEntity(Product)).toBe(insertSchemaForEntity(Product));
    });

    test('omits generated and primary columns from the writable shape', () => {
        const schema = insertSchemaForEntity(Product);
        expect(schema.safeParse({ name: 'Widget', rating: 5 }).success).toBe(true);
        expect(schema.safeParse({ name: 'x', rating: 5 }).success).toBe(false);
        // Generated/primary column is not required by the insert schema.
        expect(schema.safeParse({ name: 'Widget', rating: 5, id: 1 }).success).toBe(true);
    });

    test('insert schema is a subset of the full entity schema', () => {
        const insert = insertSchemaForEntity(Product);
        const full = schemaForEntity(Product);
        expect(insert.safeParse({ name: 'Widget', rating: 5 }).success).toBe(true);
        // The full schema requires the generated id; the insert schema does not.
        expect(full.safeParse({ name: 'Widget', rating: 5 }).success).toBe(false);
    });
});

describe('validateEntity', () => {
    test('returns without throwing for a valid entity', () => {
        const product = Object.assign(new Product(), { id: 1, name: 'Widget', rating: 4 });
        expect(() => validateEntity(Product, product)).not.toThrow();
    });

    test('throws with failing field paths', () => {
        const product = Object.assign(new Product(), { id: 1, name: 'x', rating: 4 });
        expect(() => validateEntity(Product, product)).toThrow('Entity validation failed for fields: name');
    });

    test('reports the same field paths once the schema is cached', () => {
        const product = Object.assign(new Product(), { id: 1, name: 'x', rating: 4 });
        expect(() => validateEntity(Product, product)).toThrow('Entity validation failed for fields: name');
        expect(() => validateEntity(Product, product)).toThrow('Entity validation failed for fields: name');
    });
});
