/**
 * Rule that prevents public index files from re-exporting internal underscore-prefixed files.
 */
import type { Context, ESTree } from '@oxlint/plugins';

/**
 * Whether a relative export specifier points at an internal (underscore)
 * file or directory.
 *
 * @param source - The specifier text.
 * @returns `true` for a relative path with any `_`-prefixed segment.
 */
function isInternalRelativeSpecifier(source: string): boolean {
    if (!source.startsWith('.')) {
        return false;
    }
    const path = source.split(/[?#]/u)[0].replaceAll('\\', '/');
    return path.split('/').some((segment) => segment.startsWith('_') && segment !== '.' && segment !== '..');
}

function isPublicIndexFile(filename: string): boolean {
    // Match the package barrel (`src/index.ts`) and any sub-barrel at any depth
    // under `src/` (e.g. `src/metrics/index.ts`, `src/a/b/index.ts`). An earlier
    // `/[\\/]src[\\/](?:[^\\/]+[\\/])?index\.ts$/` matched the top-level barrel
    // plus one nested level only, so a two-level-nested barrel escaped the gate
    // (RES-D / RES-AD46-DEPTH).
    return /[\\/]src(?:[\\/][^\\/]+)*[\\/]index\.ts$/u.test(filename);
}

/**
 * Reports public barrel exports that expose internal implementation files.
 */
export const noInternalFileExports = {
    meta: {
        type: 'problem',
        docs: {
            description: 'Disallow exporting internal underscore-prefixed files from public API entry points',
        },
        messages: {
            internalExport: "Exporting internal file '{{source}}' in public API (index.ts) is not allowed.",
        },
        schema: [],
    } as const,
    defaultOptions: [],
    create(context: Context) {
        const filename = context.filename ?? context.getFilename?.() ?? '';

        // Only run on public index files
        if (!isPublicIndexFile(filename)) {
            return {};
        }

        function checkSource(sourceNode: ESTree.StringLiteral): void {
            // Flag any relative specifier carrying an underscore-prefixed
            // segment: './_foo', './foo/_bar' and '../_shared' are all
            // internal, at any barrel depth.
            if (!isInternalRelativeSpecifier(sourceNode.value)) {
                return;
            }

            context.report({
                node: sourceNode,
                messageId: 'internalExport',
                data: {
                    source: sourceNode.value,
                },
            });
        }

        return {
            before() {
                // Per-file setup if needed in the future
            },
            ExportAllDeclaration(node: ESTree.ExportAllDeclaration) {
                checkSource(node.source);
            },
            ExportNamedDeclaration(node: ESTree.ExportNamedDeclaration) {
                if (node.source !== null) {
                    checkSource(node.source);
                }
            },
        };
    },
};
