/**
 */
import { formatFiles, generateFiles, type Tree } from '@nx/devkit';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateKebabName } from '../../_validators.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * Options for the `readme` generator: the package name, its short description,
 * and an optional destination directory (defaults to `packages/ndigo-<name>`).
 */
export interface ReadmeGeneratorSchema {
    /** Package name (kebab-case, without the `ndigo-` prefix). */
    name: string;
    /** Short one-line description used in the intro paragraph. */
    description?: string;
    /** Destination directory for the README (defaults to `packages/ndigo-<name>`). */
    path?: string;
}

/**
 * Scaffolds a new package README on the Ndigo standard template: a value-first
 * intro, runnable examples, and the canonical section order. The generated file
 * is a skeleton — authors replace the bracketed placeholders with real content.
 */
export default async function readmeGenerator(tree: Tree, schema: ReadmeGeneratorSchema): Promise<void> {
    const { name, description } = schema;

    validateKebabName(name, 'README name');

    const projectRoot = schema.path ?? `packages/ndigo-${name}`;

    // The runtime floor comes from the root manifest's `engines`, so the
    // generated prerequisite line can never drift from the enforced floor
    // (the template previously hard-coded an older Node version).
    const rootManifest = JSON.parse((tree.read('package.json', 'utf-8') ?? '{}') as string) as {
        engines?: { node?: string; pnpm?: string };
    };
    const floor = (raw: string | undefined, fallback: string): string =>
        raw === undefined ? fallback : raw.replace(/^>=\s*/, '').replace(/\.0\.0$/, '');
    const nodeFloor = floor(rootManifest.engines?.node, '26');
    const pnpmFloor = floor(rootManifest.engines?.pnpm, '12');

    generateFiles(tree, join(__dirname, 'files'), projectRoot, {
        name,
        description: description || 'A Ndigo package',
        nodeFloor,
        pnpmFloor,
        // Marker Nx uses to rename template files (README.md.template -> README.md).
        tmpl: '',
    });

    await formatFiles(tree);
}
