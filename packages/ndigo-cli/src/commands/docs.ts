/**
 * `ndigo docs` — list the version-matched framework guides shipped with the
 * CLI or print one guide body by slug for offline reading.
 */
import { buildCommand } from '@stricli/core';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { usageError } from '../helpers/app-scripts.js';
import { jsonFlag, writeJson } from './_output.js';

const AGENT_ASSETS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'assets', 'agent');
const GUIDES_DIR = join(AGENT_ASSETS, 'guides');
const GUIDES_MANIFEST = join(AGENT_ASSETS, 'guides.json');
const GUIDE_SITE_BASE = 'https://ndigo.dev/guides';

/** One guide entry from the shipped manifest. */
interface ShippedGuide {
    readonly slug: string;
    readonly title: string;
}

/** The shipped guides manifest shape (groups plus contributing guides). */
interface ShippedGuideManifest {
    readonly groups?: readonly { readonly guides: readonly ShippedGuide[] }[];
    readonly contributing?: readonly ShippedGuide[];
}

function loadGuides(): readonly ShippedGuide[] {
    const manifest = JSON.parse(readFileSync(GUIDES_MANIFEST, 'utf8')) as ShippedGuideManifest;
    return [...(manifest.groups ?? []).flatMap((group) => group.guides), ...(manifest.contributing ?? [])];
}

function guideUrl(slug: string): string {
    return `${GUIDE_SITE_BASE}/${slug}/`;
}

/**
 * The docs command: list shipped guides or print one guide body.
 */
export const docsCommand = buildCommand({
    async func(flags: { json?: boolean }, guide?: string) {
        const guides = loadGuides();
        if (guide === undefined) {
            if (flags.json === true) {
                writeJson({
                    version: 1,
                    count: guides.length,
                    guides: guides.map((entry) => ({ ...entry, url: guideUrl(entry.slug) })),
                });
                return;
            }
            for (const entry of guides) process.stdout.write(`${entry.slug}\t${entry.title}\n`);
            return;
        }
        const entry = guides.find((candidate) => candidate.slug === guide);
        if (entry === undefined) {
            throw usageError(`unknown guide '${guide}' — run \`ndigo docs\` to list the shipped guides`);
        }
        const path = join(GUIDES_DIR, `${entry.slug}.md`);
        if (!existsSync(path)) {
            throw new Error(`shipped guide '${entry.slug}' is missing from the CLI assets — reinstall @ndigo/cli`);
        }
        const content = readFileSync(path, 'utf8');
        if (flags.json === true) {
            writeJson({ slug: entry.slug, title: entry.title, url: guideUrl(entry.slug), content });
            return;
        }
        process.stdout.write(content.endsWith('\n') ? content : `${content}\n`);
    },
    parameters: {
        flags: { json: jsonFlag },
        positional: {
            kind: 'tuple',
            parameters: [
                {
                    parse: (value: string) => value,
                    brief: 'Guide slug from the docs index (omit to list every shipped guide).',
                    optional: true,
                    placeholder: 'guide',
                },
            ],
        },
    },
    docs: { brief: 'List or print a framework guide shipped with the CLI' },
});
