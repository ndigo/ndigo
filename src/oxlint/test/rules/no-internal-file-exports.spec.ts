/**
 */
import { RuleTester } from 'oxlint/plugins-dev';
import { noInternalFileExports } from '../../rules/no-internal-file-exports.ts';

const ruleTester = new RuleTester({
    languageOptions: {
        parserOptions: {
            sourceType: 'module',
            ecmaVersion: 'latest',
        } as RuleTester.ParserOptions,
    },
});

ruleTester.run('no-internal-file-exports', noInternalFileExports, {
    valid: [
        {
            code: "export * from './container';",
            filename: '/packages/ndigo-core/src/index.ts',
        },
        {
            code: "export * from './_util';",
            filename: '/packages/ndigo-core/src/something.ts',
        },
        {
            code: "export { foo } from './deferred';",
            filename: '/packages/ndigo-core/src/index.ts',
        },
        {
            code: "export * from './_helpers';",
            filename: '/packages/ndigo-core/test/index.ts',
        },
        {
            code: 'const foo = 1;\nexport { foo };',
            filename: '/packages/ndigo-core/src/index.ts',
        },
        // A sub-barrel under `src/` is also a public API entry point (TOL-F2).
        {
            code: "export * from './registry';",
            filename: '/packages/ndigo-telemetry/src/metrics/index.ts',
        },
        // A two-level nested barrel re-exporting a public module is fine (RES-D).
        {
            code: "export * from './registry';",
            filename: '/packages/ndigo-telemetry/src/metrics/http/index.ts',
        },
    ],
    invalid: [
        {
            code: "export * from './_util';",
            filename: '/packages/ndigo-core/src/index.ts',
            errors: [
                {
                    messageId: 'internalExport',
                    data: {
                        source: './_util',
                    },
                },
            ],
        },
        {
            code: "export * from './_constants';",
            filename: '/packages/ndigo-factory/src/index.ts',
            errors: [
                {
                    messageId: 'internalExport',
                    data: {
                        source: './_constants',
                    },
                },
            ],
        },
        {
            code: "export { foo } from './_helpers';",
            filename: '/packages/ndigo-util/src/index.ts',
            errors: [
                {
                    messageId: 'internalExport',
                    data: {
                        source: './_helpers',
                    },
                },
            ],
        },
        // A two-level nested barrel re-exporting an internal file is flagged (RES-D).
        {
            code: "export * from './_x';",
            filename: '/packages/ndigo-telemetry/src/metrics/http/index.ts',
            errors: [
                {
                    messageId: 'internalExport',
                    data: {
                        source: './_x',
                    },
                },
            ],
        },
        // Nested internal paths, not just a leading './_'.
        {
            code: "export * from './foo/_bar';",
            filename: '/packages/ndigo-core/src/index.ts',
            errors: [{ messageId: 'internalExport', data: { source: './foo/_bar' } }],
        },
        {
            code: "export { x } from '../_shared';",
            filename: '/packages/ndigo-core/src/metrics/index.ts',
            errors: [{ messageId: 'internalExport', data: { source: '../_shared' } }],
        },
    ],
});
