/**
 */
import { describe, test, expect } from 'vitest';
import { isJSONArray, isJSONObject, isJSONValue, serialize } from '../src/serializable';

describe('isJSONValue', () => {
    test('it should recognize JSON values', () => {
        const values = [123, 'abc', true, { def: 456 }];
        values.forEach((value) => expect(isJSONValue(value)).toBe(true));
    });

    test('it should recognize non-JSON values', () => {
        const values = [function () {}, { abc: function () {} }];
        values.forEach((value) => expect(isJSONValue(value)).toBe(false));
    });

    test('it should return false for cyclic and BigInt-bearing values (KRN-REV-SERIAL-16)', () => {
        const cycle: { self?: unknown } = {};
        cycle.self = cycle;
        expect(isJSONValue(cycle)).toBe(false);
        expect(isJSONValue({ count: 1n })).toBe(false);
        expect(isJSONValue([1n])).toBe(false);
    });
});

describe('isJSONObject / isJSONArray (KRN-REV-SERIAL-16)', () => {
    test('isJSONObject rejects cycles and BigInt instead of throwing', () => {
        const cycle: { self?: unknown } = {};
        cycle.self = cycle;
        expect(isJSONObject(cycle)).toBe(false);
        expect(isJSONObject({ count: 1n })).toBe(false);
        expect(isJSONObject({ ok: 1 })).toBe(true);
    });

    test('isJSONArray rejects BigInt elements instead of throwing', () => {
        expect(isJSONArray([1n])).toBe(false);
        expect(isJSONArray([1, 2])).toBe(true);
    });
});

describe('JSON predicates require a prototype-preserving round trip (#607)', () => {
    class Point {
        constructor(
            readonly x = 1,
            readonly y = 2
        ) {}
    }

    test('a class instance is not a JSON object even when its own keys match', () => {
        expect(isJSONObject(new Point())).toBe(false);
        expect(isJSONObject({ x: 1, y: 2 })).toBe(true);
    });

    test('a class instance is not a JSON value', () => {
        expect(isJSONValue(new Point())).toBe(false);
    });

    test('a null-prototype record is still a JSON object', () => {
        const nested = Object.assign(Object.create(null), { deep: true });
        const record = Object.assign(Object.create(null), { ok: 1, nested });
        expect(isJSONObject(record)).toBe(true);
    });

    test('an Array subclass is not a JSON array', () => {
        class Items extends Array<number> {}
        expect(isJSONArray(new Items(1, 2))).toBe(false);
        expect(isJSONArray([1, 2])).toBe(true);
    });
});

describe('serialize (KRN-REV-SERIAL-16)', () => {
    test('recurses non-JSON arrays instead of stringifying them', () => {
        const result = serialize([1, () => {}]);
        expect(Array.isArray(result)).toBe(true);
        expect(Array.isArray(result) ? result[0] : null).toBe(1);
    });

    test('does not throw a raw TypeError on cyclic input', () => {
        const cycle: Record<string, unknown> = {};
        cycle.self = cycle;
        expect(() => serialize(cycle)).not.toThrow();
    });
});
