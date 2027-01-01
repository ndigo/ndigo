/**
 * ConditionalJSONView: JSON serialization, ETag/304 handling, cache headers,
 * principal scoping, and 304 representation-header exclusion.
 */
import { describe, expect, test } from 'vitest';
import { MediaTypes } from '@ndigo/core';
import { PathRoute, REQUEST_HEADERS_ATTRIBUTE } from '@ndigo/router';
import { ConditionalJSONView } from '../src/conditional-json-view';
import { deriveETag } from '../src/conditional-get';

const routeWith = (method: 'GET' | 'HEAD' | 'POST', ifNoneMatch?: string): PathRoute => {
    const route = new PathRoute('/items');
    route.method = method;
    if (ifNoneMatch !== undefined) {
        route.attributes[REQUEST_HEADERS_ATTRIBUTE] = { 'if-none-match': ifNoneMatch };
    }
    return route;
};

describe('ConditionalJSONView', () => {
    test('serializes JSON and exposes the public cache headers and ETag', async () => {
        const view = new ConditionalJSONView({
            cacheControl: 'public, max-age=0, must-revalidate',
            vary: 'Accept',
            contentType: 'application/json; charset=utf-8',
        });
        const model = { items: [1, 2] };

        const result = await view.renderTo(model, routeWith('GET'));

        expect(result.status).toBe(200);
        expect(result.mediaType).toBe(MediaTypes.APPLICATION_JSON);
        expect(result.body).toBe(JSON.stringify(model));
        expect(result.headers).toEqual({
            'Cache-Control': 'public, max-age=0, must-revalidate',
            Vary: 'Accept',
            ETag: await deriveETag(JSON.stringify(model)),
            'Content-Type': 'application/json; charset=utf-8',
        });
    });

    test('returns a bodyless 304 on GET or HEAD match without representation headers', async () => {
        const view = new ConditionalJSONView({
            cacheControl: 'public, max-age=0, must-revalidate',
            vary: 'Cookie',
            contentType: 'application/json; charset=utf-8',
        });
        const body = JSON.stringify({ items: [1, 2] });
        const etag = await deriveETag(body);

        const results = await Promise.all(
            (['GET', 'HEAD'] as const).map((method) => view.renderTo({ items: [1, 2] }, routeWith(method, `W/${etag}`)))
        );
        for (const result of results) {
            expect(result.status).toBe(304);
            expect(result.body).toBe('');
            expect(result.headers).toEqual({
                'Cache-Control': 'public, max-age=0, must-revalidate',
                Vary: 'Cookie',
                ETag: etag,
            });
            expect(result.headers?.['Content-Type']).toBeUndefined();
        }
    });

    test('ignores conditional headers on non-GET/HEAD methods and returns 200 on mismatch', async () => {
        const view = new ConditionalJSONView({ cacheControl: 'private, max-age=0, must-revalidate' });
        const model = { ok: true };
        const etag = await deriveETag(JSON.stringify(model));

        const post = await view.renderTo(model, routeWith('POST', etag));
        expect(post.status).toBe(200);
        expect(post.body).toBe(JSON.stringify(model));

        const mismatch = await view.renderTo(model, routeWith('GET', '"stale"'));
        expect(mismatch.status).toBe(200);
        expect(mismatch.headers?.['ETag']).toBe(etag);
    });

    test('scope separates entity tags for identical bodies across principals', async () => {
        const model = { notifications: [] };
        const alice = new ConditionalJSONView({
            cacheControl: 'private, max-age=0, must-revalidate',
            vary: 'Cookie',
            scope: 'user-alice',
        });
        const bob = new ConditionalJSONView({
            cacheControl: 'private, max-age=0, must-revalidate',
            vary: 'Cookie',
            scope: 'user-bob',
        });

        const aliceFirst = await alice.renderTo(model, routeWith('GET'));
        const aliceAgain = await alice.renderTo(model, routeWith('GET'));
        const bobFirst = await bob.renderTo(model, routeWith('GET'));
        const aliceTag = String(aliceFirst.headers?.['ETag']);
        const bobTag = String(bobFirst.headers?.['ETag']);

        expect(aliceAgain.headers?.['ETag']).toBe(aliceTag);
        expect(bobTag).not.toBe(aliceTag);
        expect(bobTag).not.toBe(await deriveETag(JSON.stringify(model)));

        const crossPrincipal = await bob.renderTo(model, routeWith('GET', aliceTag));
        expect(crossPrincipal.status).toBe(200);
        expect(crossPrincipal.headers?.['ETag']).toBe(bobTag);

        const bobMatch = await bob.renderTo(model, routeWith('GET', bobTag));
        expect(bobMatch.status).toBe(304);
    });

    test('serializes null for a nullish model', async () => {
        const view = new ConditionalJSONView({ cacheControl: 'no-cache' });

        expect((await view.renderTo(undefined, routeWith('GET'))).body).toBe('null');
        expect((await view.renderTo(null, routeWith('GET'))).body).toBe('null');
    });
});
