/**
 * Rule that flags `@ndigo/signals` imports inside `@ndigo/orm` entity files.
 */
import type { Context, ESTree } from '@oxlint/plugins';

import { ruleUrl } from '../_docs.js';

const signalsImportPattern = /^@ndigo\/signals(?:\/|$)/u;
const ENTITY_DECORATOR = 'entity';

function isEntityFile(filename: string): boolean {
    return /[\\/]src[\\/].*\.(ts|tsx)$/u.test(filename);
}

/**
 * Reports signals imports in files that declare `@entity` classes.
 *
 * @example
 * ```ts
 * import { defineConfig } from 'oxlint';
 *
 * export default defineConfig({
 *     jsPlugins: ['@ndigo/oxlint-plugin'],
 *     rules: { '@ndigo/no-signals-in-entity': 'error' },
 * });
 * ```
 */
export const noSignalsInEntity = {
    meta: {
        type: 'problem',
        docs: {
            description: 'Disallow @ndigo/signals imports in ORM entity files',
            url: ruleUrl('no-signals-in-entity'),
            recommended: true,
        },
        messages: {
            signalsInEntity: `Do not import '@ndigo/signals' in an ORM entity — entities describe persisted columns, not reactive state. ${ruleUrl('no-signals-in-entity')}`,
        },
        schema: [],
    } as const,
    defaultOptions: [],
    create(context: Context) {
        const filename = context.filename ?? context.getFilename?.() ?? '';
        if (!isEntityFile(filename)) {
            return {};
        }

        let declaresEntity = false;
        const signalImports: ESTree.StringLiteral[] = [];

        return {
            before() {
                declaresEntity = false;
                signalImports.length = 0;
            },
            ImportDeclaration(node: ESTree.ImportDeclaration) {
                if (signalsImportPattern.test(node.source.value)) {
                    // Defer the report to Program:exit — the entity class
                    // declarations may not have been visited yet.
                    signalImports.push(node.source);
                }
            },
            ClassDeclaration(node: ESTree.Class) {
                for (const decorator of node.decorators ?? []) {
                    const expression = decorator.expression;
                    if (expression.type === 'CallExpression' && expression.callee.type === 'Identifier') {
                        if (expression.callee.name === ENTITY_DECORATOR) {
                            declaresEntity = true;
                        }
                    } else if (expression.type === 'Identifier' && expression.name === ENTITY_DECORATOR) {
                        declaresEntity = true;
                    }
                }
            },
            'Program:exit'() {
                if (!declaresEntity) return;
                for (const source of signalImports) {
                    context.report({
                        node: source,
                        messageId: 'signalsInEntity',
                    });
                }
            },
        };
    },
};
