/**
 * URL reconstruction from a route: raw target, query split, encoding preserved.
 */
import { describe, test, expect } from 'vitest';
import type { Route } from '../src/route';
import { PathRoute } from '../src/path-route';
import { routeQueryString, routeURL } from '../src/route-url';

describe('route URL helpers', () => {
    test('splits the query string off the raw target', () => {
        const route = new PathRoute('/items;color=red/42?page=2&tag=a');
        expect(routeQueryString(route)).toBe('page=2&tag=a');
        expect(routeURL(route)).toBe('/items;color=red/42?page=2&tag=a');
    });

    test('preserves the original percent-encoding', () => {
        const route = new PathRoute('/search?q=a%20b&next=%2Fitems&flag');
        expect(routeQueryString(route)).toBe('q=a%20b&next=%2Fitems&flag');
        expect(routeURL(route)).toBe('/search?q=a%20b&next=%2Fitems&flag');
    });

    test('matrix parameters are never reported as query parameters', () => {
        const route = new PathRoute('/items;color=red');
        expect(routeQueryString(route)).toBe('');
        expect(routeURL(route)).toBe('/items;color=red');
    });

    test('an empty query part is empty, not the matrix data', () => {
        const route = new PathRoute('/items;color=red?');
        expect(routeQueryString(route)).toBe('');
        expect(routeURL(route)).toBe('/items;color=red?');
    });

    test('a route whose data merges matrix and query still splits on the raw target', () => {
        // The Node adapter fills `data` from matrix segments and then query params,
        // so `data` alone cannot say where an entry came from.
        const adapterRoute = {
            length: 1,
            id: 'r1',
            path: '/items',
            raw: '/items;color=red?page=2&tag=a%20b',
            data: { color: 'red', page: '2', tag: 'a b' },
            params: null,
            attributes: {},
        } as unknown as Route;

        expect(routeQueryString(adapterRoute)).toBe('page=2&tag=a%20b');
        expect(routeURL(adapterRoute)).toBe('/items;color=red?page=2&tag=a%20b');
    });

    test('falls back to the path when there is no raw target', () => {
        const route = { path: '/health', raw: '', data: {}, params: null, attributes: {} } as unknown as Route;
        expect(routeURL(route)).toBe('/health');
        expect(routeQueryString(route)).toBe('');
    });
});
