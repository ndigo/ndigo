/**
 * Browser-bundle guard: `@ndigo/orm/contracts` must bundle for the browser
 * without pulling ORM entities, decorators, metadata, or data sources.
 */
// @vitest-environment node
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { describe, expect, test } from 'vitest';

const packageRoot = resolve(import.meta.dirname, '..');

describe('@ndigo/orm/contracts browser bundle', () => {
    test('bundles a query contract without ORM modules', async () => {
        const result = await build({
            stdin: {
                contents: `
                    import { defineQueryContract } from '@ndigo/orm/contracts';
                    import { z } from 'zod';
                    const contract = defineQueryContract({
                        filters: { status: z.enum(['open', 'closed']).optional() },
                        sortFields: ['updatedAt'],
                        maxPageSize: 100,
                    });
                    console.log(contract.parse({ status: 'open' }));
                `,
                resolveDir: packageRoot,
                loader: 'ts',
            },
            bundle: true,
            platform: 'browser',
            format: 'esm',
            write: false,
            logLevel: 'silent',
            treeShaking: false,
            alias: {
                '@ndigo/orm/contracts': resolve(packageRoot, 'src/contracts.ts'),
            },
        });

        expect(result.errors).toEqual([]);
        const output = result.outputFiles[0]?.text ?? '';
        expect(output).toContain('defineQueryContract');
        // No ORM runtime modules may enter the client bundle through this subpath.
        for (const marker of ['getEntityMetadata', 'InMemoryDataSource', 'InMemoryRepository', 'entitySpec']) {
            expect(output).not.toContain(marker);
        }
    });
});
