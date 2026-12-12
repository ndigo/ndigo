/**
 * Spec for the require-doc-header rule (summary-only, src-only).
 */
import { RuleTester } from 'oxlint/plugins-dev';
import { requireDocHeader } from '../../rules/require-doc-header.ts';

const ruleTester = new RuleTester({
    languageOptions: {
        parserOptions: {
            sourceType: 'module',
            ecmaVersion: 'latest',
        } as RuleTester.ParserOptions,
    },
});

const CANONICAL = `/**
 * Widget utilities.
 */
`;

ruleTester.run('require-doc-header', requireDocHeader, {
    valid: [
        {
            code: `${CANONICAL}export const x = 1;`,
            filename: '/packages/ndigo-core/src/widget.ts',
        },
        // Test files are exempt.
        {
            code: 'export const x = 1;',
            filename: '/packages/ndigo-core/test/widget.spec.ts',
        },
        // …but build configs and non-source locations are exempt.
        {
            code: 'export default { test: 1 };',
            filename: '/packages/ndigo-core/vitest.config.ts',
        },
        {
            code: 'console.log("no header needed");',
            filename: '/scripts/build.mjs',
        },
        // A shebang before the header is fine.
        {
            code: `#!/usr/bin/env node\n${CANONICAL}export const x = 1;`,
            filename: '/packages/ndigo-core/src/widget.ts',
        },
        // .mts/.cts/.tsx are source too.
        {
            code: `${CANONICAL}export const x = 1;`,
            filename: '/packages/ndigo-core/src/widget.mts',
        },
        // The summary requirement is package-source only: app and tooling
        // headers just need the block.
        {
            code: '/** */\nexport const x = 1;',
            filename: '/apps/05-ndigo-api/src/upload-controller.ts',
        },
        // Test files are exempt even under src/.
        {
            code: 'export const x = 1;',
            filename: '/packages/ndigo-core/src/oxlint/test/rules/widget.spec.ts',
        },
    ],
    invalid: [
        {
            code: 'export const x = 1;',
            filename: '/packages/ndigo-core/src/widget.ts',
            errors: [{ messageId: 'missingHeader' }],
        },
        // A header without a summary line is not the canonical header.
        {
            code: '/** */\nexport const x = 1;',
            filename: '/packages/ndigo-core/src/widget.ts',
            errors: [{ messageId: 'missingSummary' }],
        },
        {
            code: '/** @internal */\nexport const x = 1;',
            filename: '/packages/ndigo-core/src/widget.ts',
            errors: [{ messageId: 'missingSummary' }],
        },
        {
            code: 'export const x = 1;',
            filename: '/packages/ndigo-core/src/widget.mts',
            errors: [{ messageId: 'missingHeader' }],
        },
    ],
});
