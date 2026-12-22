// @vitest-environment node
import { describe, test, expect } from 'vitest';
import { cookieValue, getMapping, parameters, requestMapping, routeValue } from '@ndigo/dispatcher';
import { getNodeResponse } from '@ndigo/platform-node';
import type { Route } from '@ndigo/router';
import { bootNodeApp, MockHTTP } from '../src/index';

/** Sets and reads cookies through the real dispatch pipeline. */
@requestMapping('/jar')
class JarController {
    @getMapping('/set')
    @parameters({ route: routeValue() })
    set(route: Route) {
        getNodeResponse(route)?.setHeader('Set-Cookie', [
            'lang=fr; Path=/; SameSite=Lax',
            'theme=dark; Path=/; HttpOnly',
        ]);
        return { ok: true };
    }

    @getMapping('/clear')
    @parameters({ route: routeValue() })
    clear(route: Route) {
        getNodeResponse(route)?.setHeader('Set-Cookie', 'lang=; Max-Age=0; Path=/');
        return { ok: true };
    }

    @getMapping('/read')
    @parameters({ lang: cookieValue('lang'), theme: cookieValue('theme') })
    read(lang?: string, theme?: string) {
        return { lang: lang ?? null, theme: theme ?? null };
    }
}

describe('MockHTTP cookie jar', () => {
    test('is off by default', async () => {
        const mockHTTP = new MockHTTP(bootNodeApp([JarController]));

        const setRes = await mockHTTP.get('/jar/set').exec();
        expect(setRes.response.headers['set-cookie']).toBeDefined();
        const res = await mockHTTP.get('/jar/read').exec();

        expect(mockHTTP.cookies).toBeNull();
        expect(res.json()).toEqual({ lang: null, theme: null });
    });

    test('carries Set-Cookie values into the next request when enabled', async () => {
        const mockHTTP = new MockHTTP(bootNodeApp([JarController]), { cookies: true });

        await mockHTTP.get('/jar/set').exec();
        expect(mockHTTP.cookies?.toRecord()).toEqual({ lang: 'fr', theme: 'dark' });

        const res = await mockHTTP.get('/jar/read').exec();
        expect(res.json()).toEqual({ lang: 'fr', theme: 'dark' });
    });

    test('explicit request cookies override the jar', async () => {
        const mockHTTP = new MockHTTP(bootNodeApp([JarController]), { cookies: true });

        await mockHTTP.get('/jar/set').exec();
        const res = await mockHTTP.get('/jar/read').cookies({ lang: 'en' }).exec();

        expect(res.json()).toEqual({ lang: 'en', theme: 'dark' });
    });

    test('an expiring Set-Cookie removes the cookie', async () => {
        const mockHTTP = new MockHTTP(bootNodeApp([JarController]), { cookies: true });

        await mockHTTP.get('/jar/set').exec();
        await mockHTTP.get('/jar/clear').exec();

        expect(mockHTTP.cookies?.has('lang')).toBe(false);
        expect(mockHTTP.cookies?.get('theme')).toBe('dark');
    });
});
