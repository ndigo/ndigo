/**
 * Temporary registry and application fixtures for the `ui` command specs.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * A fixture with a root registry, one included chunk, two items, and an app.
 */
export interface RegistryFixture {
    /** Temporary root directory. */
    readonly root: string;
    /** Root registry path. */
    readonly registry: string;
    /** Empty application directory with a package.json. */
    readonly app: string;
    /** Removes the temporary tree. */
    cleanup(): void;
}

/**
 * Optional extra fixture items for the `ui view` markup and variant specs.
 */
export interface RegistryFixtureOptions {
    /** Add an `app-shell` block and an `alert` item with markup and variants. */
    readonly markup?: boolean;
}

/**
 * Creates the fixture tree.
 * @param options - Optional extra items.
 * @returns Paths and a cleanup function.
 */
export function createRegistryFixture(options: RegistryFixtureOptions = {}): RegistryFixture {
    const root = mkdtempSync(join(tmpdir(), 'ndigo-ui-'));
    const app = join(root, 'app');
    mkdirSync(join(root, 'pkg', 'lib'), { recursive: true });
    mkdirSync(join(root, 'pkg', 'ui'), { recursive: true });
    mkdirSync(app, { recursive: true });
    writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'ui-fixture-app', private: true }));
    writeFileSync(join(root, 'registry.json'), JSON.stringify({ name: 'fixture', include: ['pkg/registry.json'] }));
    writeFileSync(join(root, 'pkg', 'lib', 'base.ts'), 'export const base = true;\n');
    writeFileSync(join(root, 'pkg', 'ui', 'dialog.ts'), 'export const dialog = true;\n');
    writeFileSync(
        join(root, 'pkg', 'ui', 'README.md'),
        '# Dialog\n\nA modal.\n\n## Attributes\n\n- `open` (boolean)\n'
    );
    const items: Record<string, unknown>[] = [
        {
            name: 'lib',
            type: 'registry:lib',
            files: [{ path: 'lib/base.ts', type: 'registry:lib', target: '@lib/base.ts' }],
        },
        {
            name: 'dialog',
            type: 'registry:ui',
            docs: 'A modal dialog; see the item README.',
            dependencies: ['@zag-js/dialog@~1.47.0'],
            registryDependencies: ['lib'],
            files: [{ path: 'ui/dialog.ts', type: 'registry:ui', target: '@ui/dialog.ts' }],
        },
    ];
    if (options.markup === true) {
        mkdirSync(join(root, 'pkg', 'blocks', 'app-shell'), { recursive: true });
        mkdirSync(join(root, 'pkg', 'ui', 'alert'), { recursive: true });
        writeFileSync(
            join(root, 'pkg', 'blocks', 'app-shell', 'app-shell.html'),
            '<div class="nd-app-shell">\n    <main id="nd-main">Replace me</main>\n</div>\n'
        );
        writeFileSync(join(root, 'pkg', 'blocks', 'app-shell', 'README.md'), '# App shell\n\nCopy the markup.\n');
        writeFileSync(
            join(root, 'pkg', 'ui', 'alert', 'nd-alert.css'),
            [
                '.nd-alert { --nd-alert-color: var(--nd-color-info); }',
                ".nd-alert[data-variant='success'] { --nd-alert-color: var(--nd-color-success); }",
                ".nd-alert[data-variant='warning'] { --nd-alert-color: var(--nd-color-warning); }",
                ".nd-alert[data-variant='danger'] { --nd-alert-color: var(--nd-color-danger); }",
                '',
            ].join('\n')
        );
        writeFileSync(
            join(root, 'pkg', 'ui', 'alert', 'README.md'),
            [
                '# nd-alert',
                '',
                '## Variants',
                '',
                '| `data-variant` | Color token |',
                '| :--- | :--- |',
                '| `info` (default) | `--nd-color-info` |',
                '| `success` | `--nd-color-success` |',
                '| `warning` | `--nd-color-warning` |',
                '| `danger` | `--nd-color-danger` |',
                '',
            ].join('\n')
        );
        items.push(
            {
                name: 'app-shell',
                type: 'registry:block',
                title: 'App shell',
                description: 'Application frame.',
                files: [
                    {
                        path: 'blocks/app-shell/app-shell.html',
                        type: 'registry:block',
                        target: '@components/app-shell/app-shell.html',
                    },
                    {
                        path: 'blocks/app-shell/README.md',
                        type: 'registry:file',
                        target: '@components/app-shell/README.md',
                    },
                ],
            },
            {
                name: 'alert',
                type: 'registry:ui',
                title: 'Alert',
                description: 'Inline status message.',
                docs: 'Use .nd-alert with data-variant and role="status" or "alert".',
                files: [
                    {
                        path: 'ui/alert/nd-alert.css',
                        type: 'registry:file',
                        target: '@ui/nd-alert/nd-alert.css',
                    },
                    {
                        path: 'ui/alert/README.md',
                        type: 'registry:file',
                        target: '@ui/nd-alert/README.md',
                    },
                ],
            }
        );
    }
    writeFileSync(join(root, 'pkg', 'registry.json'), JSON.stringify({ items }));
    return {
        root,
        registry: join(root, 'registry.json'),
        app,
        cleanup: () => rmSync(root, { recursive: true, force: true }),
    };
}
