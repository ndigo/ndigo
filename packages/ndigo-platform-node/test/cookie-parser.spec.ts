/**
 * `Cookie` header parsing bounds and prototype-safety.
 */
import { describe, expect, it } from 'vitest';
import { parseCookies } from '../src/cookie-parser';

describe('parseCookies', () => {
    it('parses a header into a name→value record', () => {
        expect(parseCookies('a=1; b=2; c=three')).toEqual({ a: '1', b: '2', c: 'three' });
    });

    it('returns an empty record for an absent or empty header', () => {
        expect(parseCookies(undefined)).toEqual({});
        expect(parseCookies('')).toEqual({});
    });

    it('keeps the first occurrence of a duplicated name', () => {
        expect(parseCookies('a=first; a=second')).toEqual({ a: 'first' });
    });

    it('stores prototype-shaped names as ordinary cookies', () => {
        const cookies = parseCookies('__proto__=p; toString=t; constructor=c');
        expect(cookies['__proto__']).toBe('p');
        expect(cookies['toString']).toBe('t');
        expect(cookies['constructor']).toBe('c');
        expect(Object.getPrototypeOf(cookies)).toBeNull();
    });

    it('skips malformed entries and trims surrounding whitespace', () => {
        expect(parseCookies(' a = 1 ; no-equals; =empty; b=2')).toEqual({ a: '1', b: '2' });
    });

    it('throws past the cookie-count bound', () => {
        const header = Array.from({ length: 3 }, (_, index) => `c${index}=v`).join('; ');
        expect(() => parseCookies(header, { maxCookies: 2 })).toThrow('Cookie header exceeds 2 entries');
        expect(parseCookies(header, { maxCookies: 3 })).toEqual({ c0: 'v', c1: 'v', c2: 'v' });
    });

    it('throws past the value byte bound, counting UTF-8 bytes', () => {
        expect(() => parseCookies('a=12345', { maxValueBytes: 5 })).not.toThrow();
        expect(() => parseCookies('a=123456', { maxValueBytes: 5 })).toThrow('Cookie value exceeds 5 bytes');
        // 'é' is two bytes in UTF-8, so five characters are six bytes.
        expect(() => parseCookies('a=ééééé', { maxValueBytes: 5 })).toThrow('Cookie value exceeds 5 bytes');
    });
});
