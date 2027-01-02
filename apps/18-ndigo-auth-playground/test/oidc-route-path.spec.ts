/**
 * The OIDC callback route is derived from `OIDC_REDIRECT_URI`: the configured
 * path is the only callback route, with no catch-all prefix, and introspection
 * reports that effective path.
 */
// @vitest-environment node
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { HANDLER_MAPPING } from '@ndigo/dispatcher';
import type { RouteRegistry } from '@ndigo/router';
import { freePort, recordOf, startPlaygroundServer, type ServerHarness } from './harness';

const CALLBACK_PATH = '/login/oidc/callback';

describe('mode 6 — configuration-derived callback route', () => {
    let harness: ServerHarness;

    beforeAll(async () => {
        harness = await startPlaygroundServer({
            port: await freePort(),
            oidcEnabled: false,
            oidcRedirectPath: CALLBACK_PATH,
        });
    });

    afterAll(async () => {
        await harness.close();
    });

    test('the configured redirect path is the callback route', async () => {
        expect(harness.config.oidc.redirectUri).toBe(`http://127.0.0.1:${harness.port}${CALLBACK_PATH}`);
        const res = await fetch(`${harness.baseUrl}${CALLBACK_PATH}?code=x&state=y`);
        expect(res.status).toBe(503);
        expect(recordOf(await res.json())).toMatchObject({ code: 'oidc_disabled' });
    });

    test('the old fixed prefix is not registered and introspection lists the effective path', async () => {
        const oldPath = await fetch(`${harness.baseUrl}/oidc/callback`);
        expect(oldPath.status).toBe(404);

        const registry = harness.context.getValue<RouteRegistry>('routeRegistry');
        expect(registry.get('oidc.callback')?.pattern).toBe(CALLBACK_PATH);
        const routePatterns = [...registry.entries()].map(([, definition]) => definition.pattern);
        expect(routePatterns).not.toContain('/oidc/callback');
        expect(routePatterns.filter((pattern) => pattern.startsWith('/login') && pattern.includes('*'))).toEqual([]);

        const mapping = harness.context.getValue(HANDLER_MAPPING);
        const patterns = mapping.getMappingEntries().flatMap((entry) => entry.mapping.patterns());
        expect(patterns).toContain(CALLBACK_PATH);
        expect(patterns).not.toContain('/oidc/callback');
        expect(patterns.filter((pattern) => pattern.startsWith('/login') && pattern.includes('*'))).toEqual([]);
    });
});
