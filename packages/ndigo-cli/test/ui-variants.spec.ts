// @vitest-environment node
/**
 * Variant extraction from README tables and CSS attribute selectors.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { loadRegistry, readRegistryReadme } from '../src/ui/registry.js';
import { readRegistryVariants, variantsFromCss, variantsFromReadme } from '../src/ui/variants.js';
import { createRegistryFixture } from './_ui-registry-fixture.js';

let cleanup: (() => void) | undefined;

afterEach(() => {
    cleanup?.();
    cleanup = undefined;
});

describe('registry variants', () => {
    it('reads documented variants in table order', () => {
        const readme = [
            '# Component',
            '',
            '| `data-variant` | Color |',
            '| :--- | :--- |',
            '| `info` (default) | info |',
            '| `success` | success |',
            '| `danger` | danger |',
            '',
            '| `size` | Value |',
            '| :--- | :--- |',
            '| `sm` | small |',
        ].join('\n');

        expect(variantsFromReadme(readme)).toEqual(['info', 'success', 'danger']);
    });

    it('reads quoted and unquoted CSS variant selectors', () => {
        const css = [
            '/* .nd-alert[data-variant="ignored"] */',
            ".nd-alert[data-variant='success'] { color: green; }",
            '.nd-alert[data-variant="warning"] { color: amber; }',
            '.nd-alert[data-variant=danger] { color: red; }',
            ".nd-alert[data-variant='success'] { color: green; }",
        ].join('\n');

        expect(variantsFromCss(css)).toEqual(['success', 'warning', 'danger']);
    });

    it('merges README order with CSS-only variants', async () => {
        const fixture = createRegistryFixture({ markup: true });
        cleanup = fixture.cleanup;
        const registry = await loadRegistry(fixture.registry);
        const alert = registry.items.find((item) => item.name === 'alert');
        if (alert === undefined) throw new Error('fixture alert missing');

        const readme = await readRegistryReadme(alert);
        expect(await readRegistryVariants(alert, readme)).toEqual(['info', 'success', 'warning', 'danger']);
    });
});
