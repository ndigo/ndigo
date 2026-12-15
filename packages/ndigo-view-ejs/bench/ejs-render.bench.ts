/**
 * `@ndigo/view-ejs` render cost: includes vs inline markup.
 *
 * The template is compiled once either way; the include row isolates the
 * per-render cost of resolving, reading, and compiling each partial.
 */
import { afterAll, test } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EJSTemplateEngine } from '../src/ejs-template-engine';
import { benchName, sink } from '../../../benchmarks/lib/verify';

const retain = sink;

const dir = mkdtempSync(join(tmpdir(), 'ndigo-ejs-bench-'));
const page = join(dir, 'page.ejs');
writeFileSync(join(dir, 'partial.ejs'), '<li><%= item %></li>');
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const ITEMS = Array.from({ length: 20 }, (_, index) => `item-${index}`);
const INCLUDE_TEMPLATE = `<ul><% for (const item of items) { %><%- await include('partial', { item }) %><% } %></ul>`;
const INLINE_TEMPLATE = '<ul><% for (const item of items) { %><li><%= item %></li><% } %></ul>';

const engine = new EJSTemplateEngine();

test('EJS render — 20 includes vs inline', async ({ bench }) => {
    retain(await engine.render(INCLUDE_TEMPLATE, { items: ITEMS }, page));
    await bench.compare(
        bench(benchName('20 includes', 1), async () => {
            retain(await engine.render(INCLUDE_TEMPLATE, { items: ITEMS }, page));
        }),
        bench(benchName('20 inline', 1), async () => {
            retain(await engine.render(INLINE_TEMPLATE, { items: ITEMS }, page));
        })
    );
});
