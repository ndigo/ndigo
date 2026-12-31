/**
 * axe-core accessibility helper self-tests under jsdom.
 */
// @vitest-environment jsdom
import { afterEach, describe, expect, test } from 'vitest';
import { axe, AXE_JSDOM_OPTIONS, runAxe } from '../src/index';

afterEach(() => {
    document.body.replaceChildren();
});

describe('runAxe', () => {
    test('runs axe in jsdom with layout-dependent rules disabled', async () => {
        document.body.innerHTML = '<main><h1>Dashboard</h1><button type="button">Refresh</button></main>';

        const results = await runAxe(document.body);

        expect(results.violations).toEqual([]);
        expect(results.passes.length).toBeGreaterThan(0);
        expect(AXE_JSDOM_OPTIONS.rules?.['color-contrast']).toEqual({ enabled: false });
    });

    test('reports inaccessible controls and allows rule overrides', async () => {
        document.body.innerHTML = '<main><input type="text"></main>';

        const violations = await runAxe(document.body);
        expect(violations.violations.map((violation) => violation.id)).toContain('label');

        const overridden = await runAxe(document.body, {
            rules: { label: { enabled: false } },
        });
        expect(overridden.violations.map((violation) => violation.id)).not.toContain('label');
    });

    test('exposes the axe-core default export for custom runs', () => {
        expect(typeof axe.run).toBe('function');
    });
});
