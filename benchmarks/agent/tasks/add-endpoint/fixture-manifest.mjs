/**
 * The fixture manifest: the runner copies this into the work copy and rewrites
 * every `@ndigo/*` dependency to a `link:` into the checkout (and every
 * `catalog:`/`workspace:*` spec to the checkout's own install), so the fixture
 * runs against the working tree without publishing anything.
 *
 * @returns The application manifest.
 */
export default () => ({
    name: 'orders-app',
    private: true,
    type: 'module',
    scripts: {
        start: 'tsx src/index.ts',
        inspect: 'tsx src/inspect.ts',
        test: 'vitest run',
    },
    dependencies: {
        '@ndigo/context': 'workspace:*',
        '@ndigo/dispatcher': 'workspace:*',
        '@ndigo/inspect': 'workspace:*',
        '@ndigo/log': 'workspace:*',
        '@ndigo/platform-node': 'workspace:*',
        '@ndigo/router': 'workspace:*',
        '@ndigo/util': 'workspace:*',
        '@tsmetadata/polyfill': 'catalog:',
    },
    devDependencies: {
        '@ndigo/test': 'workspace:*',
        esbuild: 'catalog:',
        tsx: 'catalog:',
        vitest: 'catalog:',
    },
});
