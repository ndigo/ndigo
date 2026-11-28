/**
 * Rule that flags direct decorator-metadata writes outside the annotation primitives.
 */
import type { Context, ESTree } from '@oxlint/plugins';

/**
 * The only files allowed to assign decorator metadata directly: the
 * annotation primitives and their write helpers, all in `@ndigo/core` —
 * the one home of the storage policy.
 */
const ALLOWED_FILES = new Set([
    'packages/ndigo-core/src/annotation.ts',
    'packages/ndigo-core/src/annotation-util.ts',
    'packages/ndigo-core/src/metadata.ts',
]);

/**
 * Renders a short label for the metadata member expression, for the message.
 *
 * @param node - The member expression being written through.
 * @returns A readable label like `context.metadata`, or `'metadata'` for
 *   chains the renderer does not simplify.
 */
function labelOf(node: ESTree.MemberExpression): string {
    const object = node.object;
    if (object.type === 'Identifier') {
        return `${object.name}.metadata`;
    }
    return 'metadata';
}

/**
 * Reports decorators that assign `context.metadata[...]` directly.
 *
 * Every annotation writes through a primitive in `@ndigo/core`
 * (`methodAnnotation` / `classAnnotation` / `fieldAnnotation` /
 * `dualAnnotation` / `annotationHandle`) or a write helper
 * (`appendMetadata` / `prependMetadata` / `writeMetadata`) — one storage
 * policy, one inheritance model, one lint surface (issue #837, AD-118).
 * Reads are fine: passing `context.metadata` to a helper is the intended
 * shape, so only assignments are flagged.
 *
 * Scoped to `packages/<pkg>/src/`; the allowlist covers the primitives'
 * own files. Tests may hand-build records (fixtures simulate the compiler).
 */
export const noHandRolledAnnotations = {
    meta: {
        type: 'problem',
        docs: {
            description: 'Disallow decorator-metadata writes outside the annotation primitives in @ndigo/core',
        },
        messages: {
            handRolledWrite:
                "'{{target}}' is written directly — declare through the annotation primitives in @ndigo/core (methodAnnotation/classAnnotation/fieldAnnotation/dualAnnotation/annotationHandle) or a write helper (appendMetadata/prependMetadata/writeMetadata); see AD-118.",
        },
        schema: [],
    } as const,
    defaultOptions: [],
    create(context: Context) {
        let allowed = false;

        return {
            Program() {
                const filename = (context.filename ?? context.getFilename?.() ?? '').replaceAll('\\\\', '/');
                // Test fixtures hand-build records to simulate the compiler;
                // the rule governs runtime declaration code only.
                const isTest = filename.includes('/test/') || /\.spec\.ts$|\.test\.ts$/u.test(filename);
                allowed = isTest || [...ALLOWED_FILES].some((file) => filename.endsWith(file));
            },
            AssignmentExpression(node: ESTree.Node) {
                if (allowed || node.type !== 'AssignmentExpression') {
                    return;
                }
                const left = node.left;
                if (left.type !== 'MemberExpression' || left.object.type !== 'MemberExpression') {
                    return;
                }
                const carrier = left.object;
                const property = carrier.property;
                const namesMetadata = carrier.computed
                    ? property.type === 'Literal' && property.value === 'metadata'
                    : property.type === 'Identifier' && property.name === 'metadata';
                if (!namesMetadata) {
                    return;
                }
                context.report({
                    node: left,
                    messageId: 'handRolledWrite',
                    data: { target: labelOf(carrier) },
                });
            },
        };
    },
};
