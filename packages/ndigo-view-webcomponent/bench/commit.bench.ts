/**
 * DOMElementViewTarget commit throughput: markup parse-attach cycles with
 * model assignment and event-map rebinding in jsdom — the render path every
 * web-component view takes per navigation.
 *
 * Correctness is pinned before timing — repeated commits replace the previous
 * output (never stack) and the rendered DOM is deterministic.
 */
// @vitest-environment jsdom
import { test } from 'vitest';
import type { Route } from '@ndigo/router';
import { DOMElementViewTarget } from '../src/engine';
import { assertEquivalent, benchName, sink } from '../../../benchmarks/lib/verify';

const OPS = 1_000;
const MARKUP = '<section><h2>Bench</h2><p>Commit cycle body.</p></section>';
const MODEL = { items: ['a', 'b', 'c'], selected: 1 };
const route = { path: '/bench' } as Route;

test('commit parity', () => {
    const el = document.createElement('div');
    const target = new DOMElementViewTarget(el);
    for (let round = 0; round < 3; round++) {
        target.prepare(route);
        target.commit(MARKUP, MODEL, route);
    }
    // Replace-not-stack: exactly one section after three cycles.
    assertEquivalent('commit replaces output', el.childElementCount, 1);
    assertEquivalent('commit DOM', el.innerHTML, MARKUP);
    target.destroy();
});

test('markup commit cycles', async ({ bench }) => {
    const el = document.createElement('div');
    const target = new DOMElementViewTarget(el);
    await bench(benchName('prepare + markup commit, replace cycles', OPS), () => {
        target.prepare(route);
        target.commit(MARKUP, MODEL, route);
        sink(el.childElementCount);
    }).run();
    target.destroy();
});

test('event-map rebind cycles', async ({ bench }) => {
    const el = document.createElement('div');
    const target = new DOMElementViewTarget(el, { eventMap: { submit: 'onSubmit' } });
    await bench(benchName('setEventMap + listen/unlisten', OPS), () => {
        target.setEventMap({ submit: 'onSubmit' });
        target.listen();
        target.unlisten();
        sink(el.childElementCount);
    }).run();
    target.destroy();
});

test('identical markup re-commit', async ({ bench }) => {
    const el = document.createElement('div');
    const target = new DOMElementViewTarget(el);
    target.commit(MARKUP, MODEL, route);
    await bench(benchName('repeated identical commit', OPS), () => {
        target.commit(MARKUP, MODEL, route);
        sink(el.childElementCount);
    }).run();
    target.destroy();
});
