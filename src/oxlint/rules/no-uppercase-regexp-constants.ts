/**
 * Rule that flags UPPER_SNAKE_CASE constants initialized with a RegExp literal.
 */
import type { Context, ESTree } from '@oxlint/plugins';

const upperSnakeIdentifier = /^[A-Z][A-Z0-9_]*$/u;

function isRegExpLiteral(node: ESTree.Expression | null): node is ESTree.RegExpLiteral {
    return node !== null && node.type === 'Literal' && 'regex' in node;
}

/**
 * Whether an initializer is a RegExp literal.
 *
 * `new RegExp(...)` stays out of scope: the rule's contract covers literals
 * only (a constructor call is ordinary object creation).
 *
 * @param node - The initializer expression.
 * @returns `true` for a RegExp literal.
 */
function isRegExpInitializer(node: ESTree.Expression | null): boolean {
    return isRegExpLiteral(node);
}

/**
 * Reports UPPER_SNAKE_CASE RegExp constants.
 */
export const noUppercaseRegexpConstants = {
    meta: {
        type: 'problem',
        docs: {
            description: 'Disallow UPPER_SNAKE_CASE constants initialized with a RegExp literal',
        },
        messages: {
            uppercaseRegexp:
                "RegExp constant '{{name}}' uses UPPER_SNAKE_CASE; RegExp instances are objects, so use camelCase per STYLE_GUIDE §3.9.",
        },
        schema: [],
    } as const,
    defaultOptions: [],
    create(context: Context) {
        function checkDeclaration(declaration: ESTree.VariableDeclaration): void {
            for (const declarator of declaration.declarations) {
                const id = declarator.id;
                if (id.type !== 'Identifier' || !upperSnakeIdentifier.test(id.name)) {
                    continue;
                }
                if (isRegExpInitializer(declarator.init)) {
                    context.report({
                        node: id,
                        messageId: 'uppercaseRegexp',
                        data: {
                            name: id.name,
                        },
                    });
                }
            }
        }

        return {
            before() {
                // Per-file setup if needed in the future
            },
            VariableDeclaration(node: ESTree.VariableDeclaration) {
                checkDeclaration(node);
            },
            PropertyDefinition(node: ESTree.PropertyDefinition) {
                // Static class fields are constants too.
                if (!node.static || node.key.type !== 'Identifier' || !upperSnakeIdentifier.test(node.key.name)) {
                    return;
                }
                if (isRegExpInitializer(node.value as ESTree.Expression | null)) {
                    context.report({
                        node: node.key,
                        messageId: 'uppercaseRegexp',
                        data: {
                            name: node.key.name,
                        },
                    });
                }
            },
        };
    },
};
