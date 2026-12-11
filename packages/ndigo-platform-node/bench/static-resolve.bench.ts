/**
 * `@ndigo/platform-node` static resource resolution.
 *
 * Every static request resolves the path (realpath + stat) and, for a
 * compressible type, probes the precompressed variant (another realpath +
 * stat). The row pins that per-request filesystem cost; the raw stat row is
 * the floor it is compared against.
 */
import { afterAll, test } from 'vitest';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StaticResourceResolver } from '../src/static-resource-resolver';
import { benchName, sink } from '../../../benchmarks/lib/verify';

const retain = sink;

const dir = mkdtempSync(join(tmpdir(), 'ndigo-static-resolve-'));
writeFileSync(join(dir, 'index.html'), '<h1>hello</h1>');
writeFileSync(join(dir, 'app.js'), 'console.log(1);');
writeFileSync(join(dir, 'app.js.br'), 'compressed');
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const resolver = new StaticResourceResolver(dir);
const html = join(dir, 'index.html');
const OPS = 500;

test('StaticResourceResolver.resolve', async ({ bench }) => {
    await bench.compare(
        bench(benchName('resolve html', OPS), async () => {
            for (let index = 0; index < OPS; index++) {
                // oxlint-disable-next-line no-await-in-loop -- sequential resolutions measure per-request cost.
                retain((await resolver.resolve('index.html')).kind);
            }
        }),
        bench(benchName('resolve js + br variant', OPS), async () => {
            for (let index = 0; index < OPS; index++) {
                // oxlint-disable-next-line no-await-in-loop -- sequential resolutions measure per-request cost.
                retain((await resolver.resolve('app.js', { acceptEncoding: 'br' })).kind);
            }
        }),
        bench(benchName('stat floor', OPS), () => {
            for (let index = 0; index < OPS; index++) retain(statSync(html).size);
        })
    );
});
