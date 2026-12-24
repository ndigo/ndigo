/**
 * Browser-bundle guard: `@ndigo/auth-client` must bundle for the browser with
 * no `node:crypto` shim (the barrel cannot re-export Node-only code).
 */
// @vitest-environment node
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { describe, expect, test } from 'vitest';

const packageRoot = resolve(import.meta.dirname, '..');

describe('@ndigo/auth-client browser bundle', () => {
    test('bundles for the browser without a node:crypto shim', async () => {
        const result = await build({
            stdin: {
                contents: `
                    import { AuthClient, ClientAuthGuard } from './src/index';
                    console.log(AuthClient, ClientAuthGuard);
                `,
                resolveDir: packageRoot,
                loader: 'ts',
            },
            bundle: true,
            platform: 'browser',
            format: 'esm',
            write: false,
            logLevel: 'silent',
            // No tree shaking: every re-export the barrel reaches must also
            // resolve for the browser, not just the ones the entry uses.
            treeShaking: false,
        });

        expect(result.errors).toEqual([]);
        const output = result.outputFiles[0]?.text ?? '';
        expect(output).not.toContain('node:crypto');
    });
});
