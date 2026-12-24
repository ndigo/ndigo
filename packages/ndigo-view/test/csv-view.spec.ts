/**
 */
import { describe, expect, it } from 'vitest';
import type { Route } from '@ndigo/router';
import { CSVView } from '../src/csv-view';

const route: Route = {} as Route;

describe('CSVView', () => {
    it('derives columns from the first record and writes a header row', async () => {
        const view = new CSVView();

        const result = await view.renderTo(
            [
                { name: 'Ada', age: 36 },
                { name: 'Grace', age: 45 },
            ],
            route
        );

        expect(result.body).toBe('name,age\r\nAda,36\r\nGrace,45');
        expect(result.mediaType?.baseType).toBe('text/csv');
    });

    it('honors explicit columns and their order', async () => {
        const view = new CSVView({ columns: ['age', 'name'] });

        const result = await view.renderTo([{ name: 'Ada', age: 36 }], route);

        expect(result.body).toBe('age,name\r\n36,Ada');
    });

    it('quotes fields containing delimiters, quotes, or line breaks', async () => {
        const view = new CSVView();

        const result = await view.renderTo([{ note: 'a,b' }, { note: 'say "hi"' }, { note: 'line1\nline2' }], route);

        expect(result.body).toBe('note\r\n"a,b"\r\n"say ""hi"""\r\n"line1\nline2"');
    });

    it('writes only the header for an empty array with explicit columns', async () => {
        const view = new CSVView({ columns: ['a', 'b'] });
        expect((await view.renderTo([], route)).body).toBe('a,b');
    });

    it('honors a custom delimiter', async () => {
        const view = new CSVView({ delimiter: ';' });
        expect((await view.renderTo([{ a: 1, b: 2 }], route)).body).toBe('a;b\r\n1;2');
    });

    it('renders an empty document for an empty array without explicit columns', async () => {
        const view = new CSVView();
        expect((await view.renderTo([], route)).body).toBe('');
    });

    it('coerces null and undefined to empty cells and objects with String()', async () => {
        const view = new CSVView({ columns: ['a', 'b', 'c'] });
        const result = await view.renderTo([{ a: null, b: undefined, c: { x: 1 } }], route);
        expect(result.body).toBe('a,b,c\r\n,,[object Object]');
    });

    it('projects cells through the format hook with the raw value, column, and record', async () => {
        const seen: Array<[unknown, string, Record<string, unknown>]> = [];
        const view = new CSVView({
            columns: ['name', 'tags', 'archivedAt'],
            format: (value, column, record) => {
                seen.push([value, column, record]);
                if (column === 'tags') return (value as string[]).join('|');
                if (column === 'archivedAt') return value === null ? 'active' : 'archived';
                return value;
            },
        });
        const record = { name: 'Incident 1', tags: ['a', 'b'], archivedAt: null };

        const result = await view.renderTo([record], route);

        expect(result.body).toBe('name,tags,archivedAt\r\nIncident 1,a|b,active');
        expect(seen).toEqual([
            ['Incident 1', 'name', record],
            [['a', 'b'], 'tags', record],
            [null, 'archivedAt', record],
        ]);
    });

    it('escapes the projected value (a formatter cannot bypass CSV quoting)', async () => {
        const view = new CSVView({
            columns: ['note'],
            format: () => 'a,b',
        });
        expect((await view.renderTo([{ note: 'x' }], route)).body).toBe('note\r\n"a,b"');
    });
});
