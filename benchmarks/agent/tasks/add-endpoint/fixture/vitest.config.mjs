/**
 * The fixture's vitest lane, vendored so the fixture is self-contained.
 *
 * Oxc (Vite 8) leaves TC39 decorators untouched, so the sources that use them
 * are lowered with esbuild — the same approach as the canonical plugin,
 * `scripts/vite-plugin-lower-decorators.mjs` in the framework checkout. The
 * `@ndigo/*` dependencies resolve through `link:` to built `lib/` output
 * (already lowered), so only fixture sources are rewritten here.
 */
import { transform } from 'esbuild';
import { defineConfig } from 'vitest/config';

/** TypeScript module extensions (`.ts`, `.mts`, `.cts`, `.tsx`). */
const tsModuleRe = /\.(?:[cm]?ts|tsx)$/;

/** Cheap pre-check: a decorator starting a line, or opening a member body / parameter list. */
const decoratorRe = /^\s*@|[{(;]\s*@/m;

const lowerDecorators = () => ({
    name: 'fixture:lower-decorators',
    enforce: 'pre',
    transform(code, id) {
        const file = id.split('?')[0];
        if (!tsModuleRe.test(file) || file.includes('node_modules')) return null;
        if (!decoratorRe.test(code)) return null;
        return transform(code, { loader: 'ts', target: 'ES2022', sourcemap: true }).then((result) => ({
            code: result.code,
            map: result.map ?? null,
        }));
    },
});

export default defineConfig({
    plugins: [lowerDecorators()],
    test: {
        include: ['test/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
        exclude: ['**/node_modules/**'],
    },
});
