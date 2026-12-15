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
 * Strips TypeScript wrappers that do not change the runtime target of a
 * write: `(x as T)`, `x!`, `<T>x`, and optional chaining.
 *
 * @param node - The expression to unwrap.
 * @returns The innermost expression.
 */
function unwrap(node: ESTree.Node): ESTree.Node {
    let current = node as unknown as { type: string; expression?: ESTree.Node };
    while (
        (current.type === 'TSNonNullExpression' ||
            current.type === 'TSAsExpression' ||
            current.type === 'TSTypeAssertion' ||
            current.type === 'ChainExpression') &&
        current.expression !== undefined
    ) {
        current = current.expression as unknown as { type: string; expression?: ESTree.Node };
    }
    return current as unknown as ESTree.Node;
}

/**
 * Whether a member expression is a `*.metadata` carrier.
 *
 * @param node - The member expression.
 * @returns `true` for `context.metadata` (computed or not).
 */
function namesMetadata(node: ESTree.MemberExpression): boolean {
    const property = node.property;
    return node.computed
        ? property.type === 'Literal' && property.value === 'metadata'
        : property.type === 'Identifier' && property.name === 'metadata';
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

        /**
         * Reports a write whose left side is `*.metadata[...]` (after
         * unwrapping), regardless of the write operator.
         *
         * @param candidate - The assignment/update target or call argument.
         */
        function checkWrite(candidate: ESTree.Node): void {
            if (allowed) {
                return;
            }
            const target = unwrap(candidate);
            if (target.type !== 'MemberExpression') {
                return;
            }
            // `context.metadata[...] = …` / `context.metadata.x = …`: the
            // written member's object is the metadata carrier.
            const carrier = unwrap(target.object);
            if (carrier.type === 'MemberExpression' && namesMetadata(carrier)) {
                context.report({
                    node: target,
                    messageId: 'handRolledWrite',
                    data: { target: labelOf(carrier) },
                });
                return;
            }
            // `Object.assign(context.metadata, …)`: the target itself is the
            // carrier.
            if (namesMetadata(target)) {
                context.report({
                    node: target,
                    messageId: 'handRolledWrite',
                    data: { target: labelOf(target) },
                });
            }
        }

        return {
            Program() {
                // Normalize Windows separators: the allowlist is repo-relative
                // with forward slashes (a two-backslash replace matched none).
                const filename = (context.filename ?? context.getFilename?.() ?? '').replaceAll('\\', '/');
                // Test fixtures hand-build records to simulate the compiler;
                // the rule governs runtime declaration code only.
                const isTest = filename.includes('/test/') || /\.spec\.ts$|\.test\.ts$/u.test(filename);
                allowed = isTest || [...ALLOWED_FILES].some((file) => filename.endsWith(file));
            },
            AssignmentExpression(node: ESTree.AssignmentExpression) {
                checkWrite(node.left);
            },
            UpdateExpression(node: ESTree.UpdateExpression) {
                checkWrite(node.argument);
            },
            CallExpression(node: ESTree.CallExpression) {
                const callee = node.callee;
                if (
                    callee.type === 'MemberExpression' &&
                    !callee.computed &&
                    callee.object.type === 'Identifier' &&
                    callee.object.name === 'Object' &&
                    callee.property.type === 'Identifier' &&
                    callee.property.name === 'assign'
                ) {
                    const target = node.arguments[0];
                    if (target !== undefined) {
                        checkWrite(target as ESTree.Node);
                    }
                }
            },
        };
    },
};
