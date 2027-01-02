/**
 */
import { describe, it, expect } from 'vitest';
import { RouteRegistry, deriveKey } from '../src/route-registry';
import { RouteDefinition } from '../src/route-definition';

describe('deriveKey', () => {
    it('derives "index" for root path', () => {
        expect(deriveKey('/')).toBe('index');
        expect(deriveKey('')).toBe('index');
    });

    it('derives path segment as key', () => {
        expect(deriveKey('/users')).toBe('users');
        expect(deriveKey('/account')).toBe('account');
        expect(deriveKey('/settings')).toBe('settings');
    });

    it('derives "by{Param}" for parameterized paths', () => {
        expect(deriveKey('/{id}')).toBe('byId');
        expect(deriveKey('/{name}')).toBe('byName');
        expect(deriveKey('/{userId}')).toBe('byUserId');
    });

    it('uses explicit name when provided', () => {
        expect(deriveKey('/admin/users', 'userManagement')).toBe('userManagement');
        expect(deriveKey('/{id}', 'userProfile')).toBe('userProfile');
    });
});

describe('RouteRegistry', () => {
    it('creates an empty registry', () => {
        const registry = new RouteRegistry();
        expect(registry.keys().next().done).toBe(true);
    });

    it('registers a route definition', () => {
        const registry = new RouteRegistry();
        registry.scanSources([], {} as never);
        // No source classes with @routeMapping — just verify it doesn't throw
        expect(registry.keys().next().done).toBe(true);
    });

    it('derives route definitions from @routeMapping metadata', () => {
        // Simulate the Symbol.metadata that @routeMapping would produce
        @routeMapping('/users')
        class UsersController {
            @routeMapping('/{id}')
            handle() {}
        }

        const registry = new RouteRegistry();
        registry.scanSources([UsersController], {} as never);

        const def = registry.get('users.byId');
        expect(def).toBeDefined();
        expect(def?.pattern).toBe('/users/{id}');
    });

    it('scans a repeated source once', () => {
        @routeMapping('/users')
        class UsersController {
            @routeMapping('/{id}')
            handle() {}
        }

        const registry = new RouteRegistry();
        expect(() => registry.scanSources([UsersController, UsersController], {} as never)).not.toThrow();
        expect(registry.get('users.byId')?.pattern).toBe('/users/{id}');
    });

    it('handles root-level class routes', () => {
        @routeMapping('/')
        class IndexController {
            @routeMapping('/index')
            handle() {}
        }

        const registry = new RouteRegistry();
        registry.scanSources([IndexController], {} as never);

        const def = registry.get('index');
        expect(def).toBeDefined();
        expect(def?.pattern).toBe('/index');
    });

    it('resolves configuration-derived paths at scan time', () => {
        let classPath = '/tenants/acme';
        let callbackPath = '/login/callback';
        @routeMapping(() => classPath)
        class DynamicController {
            @routeMapping(() => callbackPath)
            callback() {}
        }

        const registry = new RouteRegistry();
        registry.scanSources([DynamicController], {} as never);

        expect(registry.get('acme.callback')?.pattern).toBe('/tenants/acme/login/callback');

        // The resolver runs during the scan, not on later reads.
        classPath = '/tenants/other';
        callbackPath = '/other';
        expect(registry.get('acme.callback')?.pattern).toBe('/tenants/acme/login/callback');
    });

    it('rejects a resolver returning an invalid path during the scan', () => {
        @routeMapping('/')
        class EmptyPathController {
            @routeMapping(() => '')
            callback() {}
        }

        const registry = new RouteRegistry();
        expect(() => registry.scanSources([EmptyPathController], {} as never)).toThrow(
            '@routeMapping("") is not allowed'
        );
    });

    it('keeps same-path variant routes distinct when each declares a name', () => {
        @routeMapping('/incidents')
        class IncidentsController {
            @routeMapping({ value: '/', name: 'list', method: 'GET', queryParams: '!view' })
            list() {}

            @routeMapping({
                value: '/',
                name: 'compactList',
                method: 'GET',
                queryParams: 'view=compact',
                matrixParams: 'color=red',
            })
            compactList() {}
        }

        const registry = new RouteRegistry();
        registry.scanSources([IncidentsController], {} as never);

        expect([...registry.keys()].sort()).toEqual(['incidents.compactList', 'incidents.list']);
        expect(registry.get('incidents.list')?.pattern).toBe('/incidents');
        expect(registry.get('incidents.compactList')?.pattern).toBe('/incidents');
        expect(registry.get('incidents.list')?.mapping).toEqual({ method: 'GET', queryParams: ['!view'] });
        expect(registry.get('incidents.compactList')?.mapping).toEqual({
            method: 'GET',
            queryParams: ['view=compact'],
            matrixParams: ['color=red'],
        });
    });
});

// ── Test helpers ─────────────────────────────────────────────────────────────

/**
 * Minimal @routeMapping decorator for testing.
 * Mirrors the behavior of the real decorator.
 */
function routeMapping(
    route:
        | string
        | (() => string)
        | {
              value: string | (() => string);
              name?: string;
              method?: string;
              queryParams?: string;
              matrixParams?: string;
          }
) {
    const conf = typeof route === 'string' || typeof route === 'function' ? { value: route } : route;
    return function <T extends Function>(
        target: T,
        context: ClassDecoratorContext | ClassMethodDecoratorContext
    ): T | void {
        if (context.kind === 'class') {
            context.metadata['route:mapping'] = conf;
            return target;
        } else if (context.kind === 'method') {
            context.metadata[`route:mapping:${String(context.name)}`] = conf;
        }
    };
}
