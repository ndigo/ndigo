/**
 * Request-header route attribute helpers.
 */
import { describe, expect, test } from 'vitest';
import { PathRoute, REQUEST_HEADERS_ATTRIBUTE, getRequestHeader, getRequestHeaders } from '../src/index';

describe('request header route helpers', () => {
    test('return an empty record when the platform did not attach headers', () => {
        const route = new PathRoute('/feed');

        expect(getRequestHeaders(route)).toEqual({});
        expect(getRequestHeader(route, 'Accept')).toBeNull();
    });

    test('read headers case-insensitively and join multi-value entries', () => {
        const route = new PathRoute('/feed');
        route.attributes[REQUEST_HEADERS_ATTRIBUTE] = {
            accept: 'application/atom+xml',
            'if-none-match': ['"v1"', 'W/"v2"'],
        };

        expect(getRequestHeaders(route)['accept']).toBe('application/atom+xml');
        expect(getRequestHeader(route, 'Accept')).toBe('application/atom+xml');
        expect(getRequestHeader(route, 'IF-NONE-MATCH')).toBe('"v1", W/"v2"');
        expect(getRequestHeader(route, 'If-Modified-Since')).toBeNull();
    });
});
