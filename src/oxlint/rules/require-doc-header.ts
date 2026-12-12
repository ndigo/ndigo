/**
 * Rule that requires a canonical Ndigo documentation header at the top of
 * every source file: a top-of-file TSDoc block whose first non-empty line is a
 * one-line module summary. Tags are not required — Ndigo follows the TSDoc
 * standard, and the summary is what the module-summary TypeDoc plugin lifts
 * onto the generated module page.
 *
 * The `header` generator (`@ndigo/generators`) creates and repairs these
 * blocks:
 *
 *   `nx generate @ndigo/generators:header --file <path> --summary "..."`
 *
 * Only files under `src/` (and app client directories) are checked; test
 * files and build configuration are exempt.
 */
import type { Context } from '@oxlint/plugins';

/** Sniffs a top-of-file TSDoc block (slash-star-star … star-slash). */
function topDocBlock(source: string): string | null {
    // A shebang is allowed before the header.
    let body = source;
    if (body.startsWith('#!')) {
        const lineEnd = body.indexOf('\n');
        body = lineEnd === -1 ? '' : body.slice(lineEnd + 1);
    }
    const match = /^\s*\/\*\*[\s\S]*?\*\//u.exec(body);
    return match ? match[0] : null;
}

/**
 * Whether a TSDoc block carries a one-line module summary: at least one
 * non-empty content line that is not a tag.
 *
 * @param block - The raw TSDoc block.
 * @returns `true` when a summary line exists.
 */
function hasSummary(block: string): boolean {
    const inner = block.replace(/^\/\*\*/u, '').replace(/\*\/$/u, '');
    return inner.split('\n').some((line) => {
        const text = line.replace(/^\s*\*?\s?/u, '').trim();
        return text.length > 0 && !text.startsWith('@');
    });
}

/** Whether the file is one the convention applies to (source only). */
function isCheckedFile(filename: string): boolean {
    return /(^|[\\/])(src|client)([\\/]|$)/u.test(filename) && /\.(?:ts|mts|cts|tsx)$/u.test(filename);
}

export const requireDocHeader = {
    meta: {
        type: 'problem',
        docs: {
            description: 'Require a canonical Ndigo doc header (top-of-file TSDoc block) on source files',
        },
        messages: {
            missingHeader:
                'Source file is missing the canonical doc header. Run \'nx generate @ndigo/generators:header --file {{file}} --summary "…"\'.',
            missingSummary:
                'Source file has a doc header without a one-line module summary. Run \'nx generate @ndigo/generators:header --file {{file}} --summary "…"\'.',
        },
        schema: [],
    } as const,
    defaultOptions: [],
    create(context: Context) {
        return {
            Program() {
                const filename = context.filename ?? context.getFilename?.() ?? '';
                if (!isCheckedFile(filename) || !context.sourceCode.text) {
                    return;
                }

                const block = topDocBlock(context.sourceCode.text);
                if (block === null) {
                    context.report({
                        node: context.sourceCode.ast,
                        messageId: 'missingHeader',
                        data: { file: filename },
                    });
                } else if (!hasSummary(block)) {
                    context.report({
                        node: context.sourceCode.ast,
                        messageId: 'missingSummary',
                        data: { file: filename },
                    });
                }
            },
        };
    },
};
