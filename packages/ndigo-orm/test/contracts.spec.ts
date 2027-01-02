/**
 * Browser-safe query contracts: shared filter/sort/pagination validation.
 */
import { describe, test, expect } from 'vitest';
import { z } from 'zod';
import { defineQueryContract } from '@ndigo/orm/contracts';
import { DEFAULT_QUERY_MAX_PAGE_SIZE, DEFAULT_QUERY_PAGE_SIZE, QUERY_SORT_DIRECTIONS } from '../src/contracts';

const INCIDENT_STATUSES = ['open', 'triaged', 'resolved'] as const;
const INCIDENT_SEARCH_LIMIT = 120;

function incidentContract() {
    return defineQueryContract({
        filters: {
            q: z.string().max(INCIDENT_SEARCH_LIMIT).optional(),
            status: z.enum(INCIDENT_STATUSES).optional(),
        },
        sortFields: ['updatedAt', 'createdAt'],
        defaultSort: [{ property: 'updatedAt', direction: 'desc' }],
        defaultPageSize: 20,
        maxPageSize: 100,
    });
}

describe('defineQueryContract', () => {
    test('exposes defaults and limits', () => {
        const contract = incidentContract();
        expect(contract.maxPageSize).toBe(100);
        expect(contract.defaultPageSize).toBe(20);
        expect(contract.sortFields).toEqual(['updatedAt', 'createdAt']);
        expect(contract.defaultSort).toEqual([{ property: 'updatedAt', direction: 'desc' }]);
        expect(DEFAULT_QUERY_MAX_PAGE_SIZE).toBe(1000);
        expect(DEFAULT_QUERY_PAGE_SIZE).toBe(20);
        expect(QUERY_SORT_DIRECTIONS).toEqual(['asc', 'desc']);
    });

    test('parses filters, pagination, and comma-separated sort clauses', () => {
        const contract = incidentContract();
        const result = contract.parse({
            q: 'outage',
            status: 'open',
            page: '2',
            size: '50',
            sort: 'createdAt:asc,updatedAt:desc',
            ignored: 'drop-me',
        });
        expect(result).toEqual({
            page: 2,
            size: 50,
            sort: [
                { property: 'createdAt', direction: 'asc' },
                { property: 'updatedAt', direction: 'desc' },
            ],
            filters: { q: 'outage', status: 'open' },
        });
    });

    test('normalizes missing/null input and default values', () => {
        const contract = incidentContract();
        const expected = {
            page: 1,
            size: 20,
            sort: [{ property: 'updatedAt', direction: 'desc' }],
            filters: {},
        };
        expect(contract.parse({})).toEqual(expected);
        expect(contract.parse(undefined)).toEqual(expected);
        expect(contract.parse(null)).toEqual(expected);
    });

    test('accepts repeated sort parameters and clamps default size to maxPageSize', () => {
        const contract = incidentContract();
        expect(contract.parse({ sort: ['updatedAt:asc', 'createdAt:desc'] }).sort).toEqual([
            { property: 'updatedAt', direction: 'asc' },
            { property: 'createdAt', direction: 'desc' },
        ]);

        const small = defineQueryContract({ filters: { q: z.string().optional() }, maxPageSize: 10 });
        expect(small.defaultPageSize).toBe(10);
        expect(small.parse({}).size).toBe(10);
    });

    test('rejects invalid sort fields, directions, and sizes with structured issues', () => {
        const contract = incidentContract();
        const invalidSort = contract.schema.safeParse({ sort: 'secretField:desc' });
        expect(invalidSort.success).toBe(false);
        if (!invalidSort.success) {
            expect(invalidSort.error.issues.map((issue) => issue.path)).toEqual([['sort']]);
            expect(invalidSort.error.issues[0]?.message).toContain('Unknown sort field "secretField"');
        }
        const badDirection = contract.schema.safeParse({ sort: 'updatedAt:sideways' });
        expect(badDirection.success).toBe(false);

        const tooLarge = contract.schema.safeParse({ size: '101' });
        expect(tooLarge.success).toBe(false);

        const badStatus = contract.schema.safeParse({ status: 'archived' });
        expect(badStatus.success).toBe(false);
        const tooLong = contract.schema.safeParse({ q: 'x'.repeat(INCIDENT_SEARCH_LIMIT + 1) });
        expect(tooLong.success).toBe(false);
    });

    test('rejects sorting when no sortFields are allowed', () => {
        const contract = defineQueryContract({});
        const result = contract.schema.safeParse({ sort: 'updatedAt:desc' });
        expect(result.success).toBe(false);
        if (!result.success) {
            expect(result.error.issues[0]?.message).toContain('sorting is not enabled');
        }
        expect(contract.parse({ sort: '' }).sort).toEqual([]);
    });

    test('rejects reserved filter names and invalid contract configuration', () => {
        expect(() => defineQueryContract({ filters: { page: z.number() } })).toThrow(/reserved query parameter/);
        expect(() => defineQueryContract({ maxPageSize: 0 })).toThrow(RangeError);
        expect(() => defineQueryContract({ maxPageSize: 10, defaultPageSize: 20 })).toThrow(RangeError);
        expect(() =>
            defineQueryContract({ sortFields: ['updatedAt'], defaultSort: [{ property: 'createdAt' }] })
        ).toThrow(/not in sortFields/);
        expect(() =>
            defineQueryContract({
                sortFields: ['updatedAt'],
                defaultSort: [{ property: 'updatedAt', direction: 'up' as never }],
            })
        ).toThrow(/direction/);
    });
});
