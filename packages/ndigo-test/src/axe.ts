/**
 * Automated accessibility checks with axe-core.
 */
import axe from 'axe-core';
import type { AxeResults, ElementContext, RunOptions } from 'axe-core';

/**
 * Rule defaults for jsdom: layout-dependent rules that cannot evaluate without
 * a layout engine are disabled. Real-browser/Playwright runs should use the
 * full rule set (omit these options or pass the browser runner).
 */
export const AXE_JSDOM_OPTIONS: RunOptions = {
    rules: {
        'color-contrast': { enabled: false },
        region: { enabled: false },
    },
};

/**
 * Runs axe-core against a DOM context with jsdom-safe defaults.
 *
 * `@ndigo/test` bundles `axe-core`, so apps that already depend on the test
 * harness need no separate accessibility package. Pass `options.rules` to
 * override individual rules; the merged rule map preserves the jsdom defaults
 * for rules not mentioned.
 *
 * @param context - Element, document, fragment, or selector to audit.
 * @param options - axe run options; `rules` merges over the jsdom defaults.
 * @returns The axe results (check `violations`).
 *
 * @example
 * ```ts
 * // @vitest-environment jsdom
 * import { runAxe } from '@ndigo/test';
 *
 * document.body.innerHTML = '<main><h1>Dashboard</h1><button type="button">Refresh</button></main>';
 * const results = await runAxe(document.body);
 * console.log(results.violations);
 * ```
 */
export function runAxe(context: ElementContext, options: RunOptions = {}): Promise<AxeResults> {
    return axe.run(context, {
        ...AXE_JSDOM_OPTIONS,
        ...options,
        rules: {
            ...AXE_JSDOM_OPTIONS.rules,
            ...options.rules,
        },
    });
}

export { axe };
