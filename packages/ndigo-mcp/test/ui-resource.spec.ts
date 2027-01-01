/**
 * MCP App documents: inlining, SEP-1865 metadata shapes, validation, and
 * breakout rejection.
 */
import { describe, expect, it } from 'vitest';
import { createUiResource, MCP_APP_MIME_TYPE } from '../src/ui-resource';
import type { UIResourceInput } from '../src/ui-resource';

describe('createUiResource', () => {
    it('builds one self-contained document with inlined CSS and a module script', () => {
        const resource = createUiResource({
            uri: 'ui://orders',
            name: 'Orders',
            title: 'Orders <app>',
            body: '<main>Orders</main>',
            trustedMarkup: true,
            css: 'main { color: red; }',
            script: 'console.log("orders");',
            csp: { connectDomains: ['https://api.example.test'] },
            permissions: { clipboardWrite: {} },
            prefersBorder: true,
        });

        expect(resource.html.startsWith('<!doctype html>')).toBe(true);
        expect(resource.html).toContain('<style>');
        expect(resource.html).toContain('<script type="module">');
        expect(resource.html).toContain('main { color: red; }');
        expect(resource.html).toContain('<main>Orders</main>');
        expect(resource.html).toContain('Orders &lt;app&gt;');
        expect(resource.ui).toEqual({
            csp: { connectDomains: ['https://api.example.test'] },
            permissions: { clipboardWrite: {} },
            prefersBorder: true,
        });
        expect(MCP_APP_MIME_TYPE).toBe('text/html;profile=mcp-app');
    });

    it('accepts spec ui:// URIs with a server/path segment', () => {
        for (const uri of ['ui://relay-incidents', 'ui://relay/incidents', 'ui://weather-server/dashboard-template']) {
            expect(createUiResource({ uri, name: 'App', body: '' }).uri).toBe(uri);
        }
        expect(() => createUiResource({ uri: 'ui://', name: 'App', body: '' })).toThrow(/ui:\/\/ resource URI/u);
        expect(() => createUiResource({ uri: 'ui://relay incidents', name: 'App', body: '' })).toThrow(
            /ui:\/\/ resource URI/u
        );
    });

    it('rejects CSS or JS that would close its inlined element', () => {
        expect(() =>
            createUiResource({ uri: 'ui://x', name: 'X', body: '', css: 'body{} </style><script>x</script>' })
        ).toThrow(/must not close its <style>/u);
        expect(() =>
            createUiResource({ uri: 'ui://x', name: 'X', body: '', script: 'console.log(1)</script>' })
        ).toThrow(/must not close its <script>/u);
    });

    it('rejects a non-ui URI', () => {
        expect(() => createUiResource({ uri: 'https://example.test', name: 'X', body: '' })).toThrow(/ui:\/\//u);
    });

    it('rejects a script type outside the MCP-approved set', () => {
        const untrustedScriptType: unknown = 'javascript';
        expect(() =>
            createUiResource({
                uri: 'ui://x',
                name: 'X',
                body: '',
                script: 'console.log(1);',
                // Test seam: cast only reaches the runtime value guard.
                scriptType: untrustedScriptType as unknown as UIResourceInput['scriptType'],
            })
        ).toThrow(/must be 'module' or 'classic'/u);
    });

    it('reports unsafe CSP characters before URL parsing and rejects non-origin values', () => {
        for (const domain of ['https:// ;', 'https://cdn.example.test; script-src *', 'https://cdn.example.test;']) {
            expect(() =>
                createUiResource({ uri: 'ui://x', name: 'X', body: '', csp: { connectDomains: [domain] } })
            ).toThrow(/contains unsafe characters/u);
        }
        expect(() =>
            createUiResource({
                uri: 'ui://x',
                name: 'X',
                body: '',
                csp: { connectDomains: ['ftp://example.test'] },
            })
        ).toThrow(/must use http, https, ws, or wss/u);
        expect(() =>
            createUiResource({
                uri: 'ui://x',
                name: 'X',
                body: '',
                csp: { connectDomains: ['https://api.example.test/v1'] },
            })
        ).toThrow(/must be an origin without a path/u);
    });

    it('validates permissions as the spec object map with an allowlist', () => {
        expect(() =>
            createUiResource({
                uri: 'ui://x',
                name: 'X',
                body: '',
                // Test seam: a raw string array is the pre-spec shape.
                permissions: ['clipboardWrite'] as unknown as UIResourceInput['permissions'],
            })
        ).toThrow(/must be an object map/u);
        expect(() =>
            createUiResource({
                uri: 'ui://x',
                name: 'X',
                body: '',
                permissions: { fullscreen: {} } as unknown as UIResourceInput['permissions'],
            })
        ).toThrow(/unsupported permission 'fullscreen'/u);
        expect(() =>
            createUiResource({
                uri: 'ui://x',
                name: 'X',
                body: '',
                permissions: { camera: { zoom: true } } as unknown as UIResourceInput['permissions'],
            })
        ).toThrow(/permissions\.camera .* must be an empty object/u);
    });

    it('rejects wildcard or URL-shaped sandbox domains', () => {
        for (const domain of ['*.example.test', 'https://panel.example.test', 'panel example.test', 'panel;test']) {
            expect(() => createUiResource({ uri: 'ui://x', name: 'X', body: '', domain })).toThrow(
                /domain for 'ui:\/\/x' must be a host name/u
            );
        }
        expect(createUiResource({ uri: 'ui://x', name: 'X', body: '', domain: 'panel.example.test' }).ui).toEqual({
            domain: 'panel.example.test',
        });
    });

    it('escapes untrusted body markup by default', () => {
        const resource = createUiResource({
            uri: 'ui://orders',
            name: 'Orders',
            body: '<main>Orders</main>',
        });

        expect(resource.html).toContain('&lt;main&gt;Orders&lt;/main&gt;');
    });
});
