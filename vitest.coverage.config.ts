import { defineConfig } from 'vitest/config';
import { lowerDecorators } from './scripts/vite-plugin-lower-decorators.mjs';
import { ndigoAliases } from './vitest.aliases';

/**
 * Coverage lane for the security-critical packages (TST-01, review #926).
 *
 * Thresholds are a RATCHET, not a target: they pin each metric at (or just
 * under) the measured baseline so regressions fail the lane while deliberate
 * work raises them. The scoped include keeps the lane fast — the rest of the
 * monorepo remains on the plain `pnpm test` lane until its thresholds are
 * earned the same way.
 *
 * `environment: 'node'` covers every included package; jsdom-dependent specs
 * opt in per file (the three browser-shaped http specs and island-view carry
 * the docblock). The floors pool the whole include set: #943's dispatcher/
 * router/http/view expansion re-baselined branches and lines just under the
 * new combined measurement (dispatcher's route-metadata surface and http's
 * interceptor branches are the deep ones) — raise as work lands.
 */
const FLOORS = {
    statements: 87,
    branches: 79.4,
    functions: 79.5,
    lines: 87.1,
};

export default defineConfig({
    plugins: [lowerDecorators()],
    test: {
        globals: true,
        environment: 'node',
        setupFiles: [],
        include: [
            'packages/ndigo-core/test/**/*.spec.ts',
            'packages/ndigo-platform-node/test/**/*.spec.ts',
            'packages/ndigo-auth-core/test/**/*.spec.ts',
            'packages/ndigo-auth-server/test/**/*.spec.ts',
            'packages/ndigo-auth-client/test/**/*.spec.ts',
            'packages/ndigo-dispatcher/test/**/*.spec.ts',
            'packages/ndigo-router/test/**/*.spec.ts',
            'packages/ndigo-http/test/**/*.spec.ts',
            'packages/ndigo-view/test/**/*.spec.ts',
        ],
        exclude: ['**/node_modules/**', '**/dist/**', '**/lib/**', '**/coverage/**', '**/e2e/**'],
        coverage: {
            provider: 'v8',
            include: [
                'packages/ndigo-core/src/**',
                'packages/ndigo-platform-node/src/**',
                'packages/ndigo-auth-core/src/**',
                'packages/ndigo-auth-server/src/**',
                'packages/ndigo-auth-client/src/**',
                'packages/ndigo-dispatcher/src/**',
                'packages/ndigo-router/src/**',
                'packages/ndigo-http/src/**',
                'packages/ndigo-view/src/**',
            ],
            exclude: ['**/lib/**', '**/*.d.ts'],
            reporter: ['text-summary'],
            thresholds: {
                statements: FLOORS.statements,
                branches: FLOORS.branches,
                functions: FLOORS.functions,
                lines: FLOORS.lines,
            },
        },
    },
    resolve: {
        alias: ndigoAliases,
    },
});
