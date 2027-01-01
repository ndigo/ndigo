/**
 * Conditional-GET helpers for dynamic views.
 */
import { describe, expect, test } from 'vitest';
import { MediaTypes } from '@ndigo/core';
import { PathRoute, REQUEST_HEADERS_ATTRIBUTE } from '@ndigo/router';
import { conditionalGet, deriveETag, ifNoneMatchMatches } from '../src/conditional-get';

const routeWith = (method: 'GET' | 'HEAD' | 'POST', ifNoneMatch?: string): PathRoute => {
    const route = new PathRoute('/feed.xml');
    route.method = method;
    if (ifNoneMatch !== undefined) {
        route.attributes[REQUEST_HEADERS_ATTRIBUTE] = { 'if-none-match': ifNoneMatch };
    }
    return route;
};

describe('deriveETag', () => {
    test('returns a stable quoted SHA-256 entity tag for strings and bytes', async () => {
        const etag = await deriveETag('<feed>v1</feed>');

        expect(etag).toMatch(/^"[0-9a-f]{64}"$/);
        expect(await deriveETag(new TextEncoder().encode('<feed>v1</feed>'))).toBe(etag);
        expect(await deriveETag('<feed>v2</feed>')).not.toBe(etag);
    });
});

describe('ifNoneMatchMatches', () => {
    test('matches exact, weak, listed, and wildcard entity tags', () => {
        expect(ifNoneMatchMatches('"v1"', '"v1"')).toBe(true);
        expect(ifNoneMatchMatches('W/"v1"', '"v1"')).toBe(true);
        expect(ifNoneMatchMatches('"v1"', 'W/"v1"')).toBe(true);
        expect(ifNoneMatchMatches('"stale", W/"v1"', '"v1"')).toBe(true);
        expect(ifNoneMatchMatches('*', '"v1"')).toBe(true);
        expect(ifNoneMatchMatches('"a,b", "v1"', '"a,b"')).toBe(true);
        // Multiple header lines (Node string[]) are joined before parsing.
        expect(ifNoneMatchMatches(['"old"', 'W/"v1"'], '"v1"')).toBe(true);
        expect(ifNoneMatchMatches(['"a,b"', '"v1"'], '"a,b"')).toBe(true);
        expect(ifNoneMatchMatches([], '"v1"')).toBe(false);
    });

    test('rejects mismatches and absent values', () => {
        expect(ifNoneMatchMatches('"stale"', '"v1"')).toBe(false);
        expect(ifNoneMatchMatches('', '"v1"')).toBe(false);
        expect(ifNoneMatchMatches(null, '"v1"')).toBe(false);
        expect(ifNoneMatchMatches(undefined, '"v1"')).toBe(false);
        expect(ifNoneMatchMatches('*', '')).toBe(false);
    });
});

describe('conditionalGet', () => {
    test('derives an ETag from a string body and preserves the response', async () => {
        const result = await conditionalGet(routeWith('GET'), {
            status: 200,
            mediaType: MediaTypes.APPLICATION_ATOM_XML.withCharset('utf-8'),
            headers: { 'Cache-Control': 'no-cache' },
            body: '<feed/>',
        });

        expect(result.status).toBe(200);
        expect(result.body).toBe('<feed/>');
        expect(result.mediaType?.toString()).toBe('application/atom+xml;charset=utf-8');
        expect(result.headers?.['Cache-Control']).toBe('no-cache');
        expect(result.headers?.['ETag']).toBe(await deriveETag('<feed/>'));
    });

    test('returns a bodyless 304 when If-None-Match matches on GET or HEAD', async () => {
        const etag = await deriveETag('<feed/>');
        const results = await Promise.all(
            (['GET', 'HEAD'] as const).map((method) =>
                conditionalGet(routeWith(method, `"old", W/${etag}`), {
                    headers: { 'Cache-Control': 'no-cache', 'Content-Length': '7' },
                    body: '<feed/>',
                })
            )
        );

        for (const result of results) {
            expect(result.status).toBe(304);
            expect(result.body).toBe('');
            expect(result.headers?.['ETag']).toBe(etag);
            expect(result.headers?.['Cache-Control']).toBe('no-cache');
            expect(result.headers?.['Content-Length']).toBeUndefined();
        }
    });

    test('serves the body with status 200 when If-None-Match does not match', async () => {
        const result = await conditionalGet(routeWith('GET', '"stale"'), { body: '<feed/>' });

        expect(result.status).toBe(200);
        expect(result.body).toBe('<feed/>');
        expect(result.headers?.['ETag']).toBe(await deriveETag('<feed/>'));
    });

    test('applies representationHeaders only to the non-304 response', async () => {
        const etag = await deriveETag('<feed/>');
        const options = {
            representationHeaders: { 'Content-Type': 'application/atom+xml; charset=utf-8' },
        };

        const full = await conditionalGet(
            routeWith('GET', '"stale"'),
            {
                headers: { 'Cache-Control': 'no-cache', Vary: 'Accept' },
                body: '<feed/>',
            },
            options
        );
        expect(full.status).toBe(200);
        expect(full.headers).toEqual({
            'Cache-Control': 'no-cache',
            Vary: 'Accept',
            ETag: etag,
            'Content-Type': 'application/atom+xml; charset=utf-8',
        });

        const notModified = await conditionalGet(
            routeWith('GET', etag),
            {
                headers: { 'Cache-Control': 'no-cache', Vary: 'Accept' },
                body: '<feed/>',
            },
            options
        );
        expect(notModified.status).toBe(304);
        expect(notModified.headers).toEqual({
            'Cache-Control': 'no-cache',
            Vary: 'Accept',
            ETag: etag,
        });
        expect(notModified.headers?.['Content-Type']).toBeUndefined();
    });

    test('uses an explicit or existing entity tag and requires one for streams', async () => {
        const streamed = (async function* () {
            yield 'chunk';
        })();
        await expect(conditionalGet(routeWith('GET'), { body: streamed })).rejects.toThrow(/explicit etag/);

        let closed = false;
        const closable = {
            [Symbol.asyncIterator]: () => ({
                next: async () => ({ done: false, value: 'chunk' }),
                return: async () => {
                    closed = true;
                    return { done: true, value: undefined };
                },
            }),
        };
        const explicit = await conditionalGet(routeWith('GET', '"v1"'), { body: closable }, { etag: '"v1"' });
        expect(explicit.status).toBe(304);
        expect(explicit.body).toBe('');
        expect(closed).toBe(true);

        const existing = await conditionalGet(routeWith('GET'), {
            headers: { etag: '"from-header"' },
            body: 'ignored',
        });
        expect(existing.headers?.['ETag']).toBe('"from-header"');
    });

    test('does not evaluate If-None-Match for non-GET/HEAD methods or non-200 results', async () => {
        const etag = await deriveETag('<feed/>');
        const post = await conditionalGet(routeWith('POST', etag), { body: '<feed/>' });
        expect(post.status).toBe(200);
        expect(post.body).toBe('<feed/>');

        const created = await conditionalGet(routeWith('GET', etag), { status: 201, body: '<feed/>' });
        expect(created.status).toBe(201);
        expect(created.body).toBe('<feed/>');
    });
});
