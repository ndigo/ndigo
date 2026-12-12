/**
 */
import { RuleTester } from 'oxlint/plugins-dev';
import { noHandRolledAnnotations } from '../../rules/no-hand-rolled-annotations.ts';

const ruleTester = new RuleTester({
    languageOptions: {
        parserOptions: {
            sourceType: 'module',
            ecmaVersion: 'latest',
        } as RuleTester.ParserOptions,
    },
});

ruleTester.run('no-hand-rolled-annotations', noHandRolledAnnotations, {
    valid: [
        // The primitives themselves may write metadata
        {
            code: 'export function methodAnnotation(name: string) {\n    return function (target: unknown, context: ClassMethodDecoratorContext) {\n        context.metadata[`${name}:${String(context.name)}`] = value;\n        return target;\n    };\n}',
            filename: '/packages/ndigo-core/src/annotation.ts',
        },
        // The write helpers may write metadata
        {
            code: 'export function appendMetadata(metadata: Record<string, unknown>, key: string, value: unknown) {\n    metadata[key] = [...(metadata[key] ?? []), value];\n}',
            filename: '/packages/ndigo-core/src/annotation-util.ts',
        },
        {
            code: 'export function ensureSymbolMetadata(target: unknown) {\n    const carrier = target?.constructor;\n    return (carrier[Symbol.metadata] ??= {});\n}',
            filename: '/packages/ndigo-core/src/metadata.ts',
        },
        // Reads are not writes — passing the record to a helper is the shape
        {
            code: 'export function column(options?: ColumnOptions) {\n    return function (_value: undefined, context: ClassFieldDecoratorContext) {\n        appendMetadata(context.metadata, columnsSpec.key, { fieldName: String(context.name) });\n    };\n}',
            filename: '/packages/ndigo-orm/src/decorators.ts',
        },
        // Reading a key off the record
        {
            code: 'export function getSpec(target: unknown) {\n    return getSymbolMetadata(target)[SOME_KEY];\n}',
            filename: '/packages/ndigo-scheduler/src/scheduled.ts',
        },
        // Non-decorator metadata (not `.metadata`) is out of scope
        {
            code: 'export function stash(state: { data: unknown[] }) {\n    state.data = [];\n}',
            filename: '/packages/ndigo-cache/src/stash.ts',
        },
        // Tests may hand-build records (fixtures simulate the compiler)
        {
            code: 'function setHandlerMetadata(handler: object, metadata: Record<string, unknown>): void {\n    (handler as { [Symbol.metadata]?: Record<string, unknown> })[Symbol.metadata] = metadata;\n}',
            filename: '/packages/ndigo-auth-core/test/decorators.spec.ts',
        },
        // spec-suffixed files are tests too, wherever they live
        {
            code: 'export function fakeDecorator(target: unknown, context: ClassDecoratorContext) {\n    context.metadata["flag"] = true;\n}',
            filename: '/packages/ndigo-flags/test/fixture.spec.ts',
        },
    ],
    invalid: [
        // The classic hand-rolled decorator write
        {
            code: 'export function configuration(target: unknown, context: ClassDecoratorContext) {\n    context.metadata[CONFIG_KEY] = true;\n    return target;\n}',
            filename: '/packages/ndigo-context/src/some-decorator.ts',
            errors: [{ messageId: 'handRolledWrite' }],
        },
        // Method-key write
        {
            code: 'export function mark(route: string) {\n    return function (target: unknown, context: ClassMethodDecoratorContext) {\n        context.metadata[`route:${String(context.name)}`] = route;\n    };\n}',
            filename: '/packages/ndigo-dispatcher/src/marker.ts',
            errors: [{ messageId: 'handRolledWrite' }],
        },
        // A longer receiver chain still ends in `.metadata`
        {
            code: 'export function write(decoratorContext: { metadata: Record<string, unknown> }) {\n    decoratorContext.metadata[`key`] = true;\n}',
            filename: '/packages/ndigo-flags/src/gate.ts',
            errors: [{ messageId: 'handRolledWrite' }],
        },
        // Not even the declaring package escapes — only the primitives' files
        {
            code: 'export function sharedDependency(options?: SharedOptions) {\n    return function (target: Function, context: ClassDecoratorContext) {\n        context.metadata[SHARED_KEY] = { singleton: true, ...options };\n        return target;\n    };\n}',
            filename: '/packages/ndigo-core/src/shared.ts',
            errors: [{ messageId: 'handRolledWrite' }],
        },
        // TypeScript wrappers do not change the runtime target
        {
            code: 'export function mark(context: ClassDecoratorContext, key: string) {\n    (context.metadata as Record<string, unknown>)[key] = true;\n}',
            filename: '/packages/ndigo-context/src/wrapped.ts',
            errors: [{ messageId: 'handRolledWrite' }],
        },
        {
            code: 'export function mark(context: ClassDecoratorContext, key: string) {\n    context.metadata![key] = true;\n}',
            filename: '/packages/ndigo-context/src/non-null.ts',
            errors: [{ messageId: 'handRolledWrite' }],
        },
        // Update operators and Object.assign are writes too
        {
            code: 'export function bump(context: ClassDecoratorContext) {\n    context.metadata.count++;\n}',
            filename: '/packages/ndigo-context/src/counter.ts',
            errors: [{ messageId: 'handRolledWrite' }],
        },
        {
            code: 'export function copy(context: ClassDecoratorContext, other: object) {\n    Object.assign(context.metadata, other);\n}',
            filename: '/packages/ndigo-context/src/copy.ts',
            errors: [{ messageId: 'handRolledWrite' }],
        },
    ],
});
