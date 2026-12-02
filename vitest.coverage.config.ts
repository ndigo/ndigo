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
 */
const FLOORS = {
    statements: 84.5,
    branches: 76,
    functions: 77.5,
    lines: 84.5,
};

export default defineConfig({
    plugins: [lowerDecorators()],
    test: {
        globals: true,
        environment: 'node',
        setupFiles: [],
        include: [
            'packages/ndigo-core/test/**/*.spec.ts',
            'packages/ndigo-auth-core/test/**/*.spec.ts',
            'packages/ndigo-auth-server/test/**/*.spec.ts',
            'packages/ndigo-auth-client/test/**/*.spec.ts',
        ],
        exclude: ['**/node_modules/**', '**/dist/**', '**/lib/**', '**/coverage/**', '**/e2e/**'],
        coverage: {
            provider: 'v8',
            include: [
                'packages/ndigo-core/src/**',
                'packages/ndigo-auth-core/src/**',
                'packages/ndigo-auth-server/src/**',
                'packages/ndigo-auth-client/src/**',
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
