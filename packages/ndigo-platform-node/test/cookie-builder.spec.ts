// @vitest-environment node
import { describe, expect, test } from 'vitest';
import { IllegalStateError } from '@ndigo/core';
import { buildCookie } from '../src/cookie-builder';

describe('buildCookie', () => {
    test('defaults to Path=/ and SameSite=Lax', () => {
        expect(buildCookie('lang', 'fr')).toBe('lang=fr; Path=/; SameSite=Lax');
    });

    test('serializes every attribute', () => {
        expect(
            buildCookie('prefs', 'dark', {
                path: '/app',
                domain: 'example.com',
                maxAge: 3600,
                expires: new Date('2026-01-01T00:00:00Z'),
                httpOnly: true,
                secure: true,
                sameSite: 'Strict',
                partitioned: true,
            })
        ).toBe(
            'prefs=dark; Path=/app; Domain=example.com; Max-Age=3600; Expires=Thu, 01 Jan 2026 00:00:00 GMT; ' +
                'HttpOnly; Secure; SameSite=Strict; Partitioned'
        );
    });

    test('floors Max-Age and accepts an Expires string', () => {
        expect(buildCookie('a', 'b', { maxAge: 12.9, expires: 'Thu, 01 Jan 1970 00:00:00 GMT' })).toBe(
            'a=b; Path=/; Max-Age=12; Expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax'
        );
    });

    test('rejects invalid names and unsafe values', () => {
        expect(() => buildCookie('bad name', 'v')).toThrow(IllegalStateError);
        expect(() => buildCookie('', 'v')).toThrow(IllegalStateError);
        expect(() => buildCookie('ok', 'a;b')).toThrow(IllegalStateError);
        expect(() => buildCookie('ok', 'a\r\nSet-Cookie: x=y')).toThrow(IllegalStateError);
        expect(() => buildCookie('ok', 'v', { expires: 'soon; Secure' })).toThrow(IllegalStateError);
        expect(() => buildCookie('ok', 'v', { maxAge: Number.POSITIVE_INFINITY })).toThrow(IllegalStateError);
    });

    test('enforces cookie prefix and SameSite=None rules', () => {
        expect(() => buildCookie('__Host-a', 'v', { secure: false })).toThrow(IllegalStateError);
        expect(() => buildCookie('__Host-a', 'v', { secure: true, domain: 'example.com' })).toThrow(IllegalStateError);
        expect(() => buildCookie('__Secure-a', 'v')).toThrow(IllegalStateError);
        expect(() => buildCookie('a', 'v', { sameSite: 'None' })).toThrow(IllegalStateError);

        expect(buildCookie('__Host-a', 'v', { secure: true })).toBe('__Host-a=v; Path=/; Secure; SameSite=Lax');
        expect(buildCookie('a', 'v', { sameSite: 'None', secure: true })).toBe('a=v; Path=/; Secure; SameSite=None');
    });
});
