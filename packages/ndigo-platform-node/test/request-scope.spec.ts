/**
 * The request scope: ambient access to the dispatching request, and the
 * principal reader that rides on it.
 */
// @vitest-environment node
import { describe, expect, test } from 'vitest';
import { DefaultPrincipal } from '@ndigo/auth-core';
import type { Route } from '@ndigo/router';

import { NODE_REQUEST_ATTRIBUTE, type NodeRequest } from '../src/node-request';
import { currentPrincipal, currentRoute, currentNodeRequest, runWithRequestScope } from '../src/request-scope';

/** Builds a minimal dispatched route with a node request hanging off it. */
function routeWith(session: Record<string, unknown>, path: string = '/orders'): Route {
    const request = { headers: {}, body: {}, cookies: {}, session } as NodeRequest;
    return {
        length: 1,
        id: 'route-1',
        path,
        raw: path,
        data: {},
        params: null,
        method: 'GET',
        attributes: { [NODE_REQUEST_ATTRIBUTE]: request },
    } as unknown as Route;
}

describe('request scope', () => {
    test('reads as empty outside dispatch', () => {
        expect(currentRoute()).toBeUndefined();
        expect(currentNodeRequest()).toBeUndefined();
        expect(currentPrincipal()).toBeNull();
    });

    test('exposes the route and request inside the scope', () => {
        const route = routeWith({ principal: new DefaultPrincipal('usr_1', 'Ada') });
        runWithRequestScope(route, () => {
            expect(currentRoute()).toBe(route);
            expect(currentNodeRequest()).toBe(route.attributes[NODE_REQUEST_ATTRIBUTE]);
            expect(currentPrincipal()?.id).toBe('usr_1');
        });
        expect(currentRoute()).toBeUndefined();
    });

    test('survives await boundaries inside the scope', async () => {
        const route = routeWith({});
        await runWithRequestScope(route, async () => {
            await Promise.resolve();
            expect(currentRoute()).toBe(route);
        });
    });

    test('a principal-shaped bag value is the principal; anything else is null', () => {
        const junk = { id: 'x', name: 'not a principal' };
        const route = routeWith({ principal: junk });
        runWithRequestScope(route, () => {
            expect(currentPrincipal()).toBeNull();
        });

        const anonymous = routeWith({});
        runWithRequestScope(anonymous, () => {
            expect(currentPrincipal()).toBeNull();
        });
    });

    test('a route without a node request runs unwrapped', () => {
        const route = {
            id: 'r',
            path: '/x',
            data: {},
            params: null,
            method: 'GET',
            attributes: {},
        } as unknown as Route;
        runWithRequestScope(route, () => {
            expect(currentRoute()).toBeUndefined();
            expect(currentNodeRequest()).toBeUndefined();
            expect(currentPrincipal()).toBeNull();
        });
    });
});
