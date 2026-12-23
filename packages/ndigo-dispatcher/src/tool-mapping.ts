/**
 * `@toolMapping` — declarative MCP tool metadata ( P3).
 *
 * Passive metadata, like `@whenFeature`: a `Symbol.metadata` key and a reader
 * for the MCP tool projector. The same handler remains a REST route; the
 * decorator only opts it into an agent-facing tool surface.
 */
import '@tsmetadata/polyfill';
import { assertDecoratorTarget, FrameworkError, methodAnnotation } from '@ndigo/core';

/**
 * Metadata key for `@toolMapping`; the method name is appended as
 * `${TOOL_MAPPING_KEY}:<methodName>` (one tool per method).
 */
export const TOOL_MAPPING_KEY = 'mcp:toolMapping';

/**
 * The tool-mapping handle: `@toolMapping` writes it, the projector reads it.
 */
const toolMappingSpec = methodAnnotation<ToolMappingMetadata>(TOOL_MAPPING_KEY, { advised: false });

const toolNamePattern = /^[a-z][a-z0-9_]*$/u;
const secretPathPattern = /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/u;

/** Tool metadata declared by {@link toolMapping}.
 *
 * @example
 * ```ts
 * const metadata: ToolMappingMetadata = { name: 'get_order', readOnly: true };
 * ```
 */
export interface ToolMappingMetadata {
    /** MCP tool name (snake_case); defaults to the method name. */
    readonly name?: string;
    /** One-line tool description; defaults to the route summary. */
    readonly description?: string;
    /** Mark the tool read-only (mutating tools are gated by policy). */
    readonly readOnly?: boolean;
    /**
     * Mark the tool as significant or hard to reverse. Projected to MCP
     * `destructiveHint` and to the neutral `consequentialHint`; hosts that
     * support confirmations should ask a person first. Declare
     * `consequential: false` for a mutation that is safe to repeat or easy to
     * undo (an append), so it is not advertised as destructive.
     */
    readonly consequential?: boolean;
    /**
     * Mark the tool as safe to call repeatedly with the same arguments.
     * Projected to MCP `idempotentHint`; omitted when undeclared.
     */
    readonly idempotent?: boolean;
    /**
     * Dot-separated result field paths that are replaced with the shared
     * `<redacted>` sentinel before the result reaches the transport (for
     * example `['accessToken', 'profile.number']`). Array elements match
     * through their parent path.
     */
    readonly secret?: readonly string[];
    /**
     * MCP Apps resource URI (`ui://…`) rendered by the host after the call.
     * Projected as `_meta.ui.resourceUri`.
     */
    readonly ui?: string;
}

/**
 * Marks a handler method as an MCP tool.
 *
 * @param options - Optional name, description, and read-only hint.
 * @returns The method decorator.
 * @throws When the name is not snake_case or the decorator targets a
 *   non-method.
 *
 * @example
 * ```ts
 * class OrdersController {
 *     @getMapping('/:id')
 *     @parameters({ id: pathValue() })
 *     @toolMapping({ name: 'get_order', readOnly: true })
 *     getOrder({ id }: { id: string }): { id: string } {
 *         return { id };
 *     }
 * }
 * ```
 */
export function toolMapping(options: ToolMappingMetadata = {}) {
    const name = options.name;
    if (name !== undefined && !toolNamePattern.test(name)) {
        throw new TypeError(
            `@toolMapping name must be snake_case starting with a letter — received '${String(name)}'.`
        );
    }
    const ui = options.ui;
    if (ui !== undefined && (!ui.startsWith('ui://') || /\s/u.test(ui))) {
        throw new TypeError(`@toolMapping ui must be a ui:// resource URI — received '${String(ui)}'.`);
    }
    for (const path of options.secret ?? []) {
        if (typeof path !== 'string' || !secretPathPattern.test(path)) {
            throw new TypeError(
                `@toolMapping secret paths must be dot-separated identifiers — received '${String(path)}'.`
            );
        }
    }
    if (options.readOnly === true && options.consequential === true) {
        throw new TypeError(
            '@toolMapping cannot be both readOnly and consequential — a read cannot be hard to reverse.'
        );
    }
    return function (target: unknown, context: ClassMethodDecoratorContext): void {
        void target;
        assertDecoratorTarget(context, ['method'], 'toolMapping');
        toolMappingSpec(options)(target as Function, context);
    };
}

/**
 * Derives the default snake_case tool name from a handler method name.
 *
 * The rule is shared with `@ndigo/inspect`, so a manifest and `tools/list`
 * cannot disagree about an unnamed tool.
 *
 * @param methodName - The decorated method name.
 * @returns The snake_case tool name.
 * @throws When the derived name is not valid snake_case.
 *
 * @example
 * ```ts
 * defaultToolName('getOrder'); // 'get_order'
 * ```
 */
export function defaultToolName(methodName: string): string {
    const name = methodName
        .replace(/([a-z0-9])([A-Z])/gu, '$1_$2')
        .replace(/[^A-Za-z0-9_]/gu, '_')
        .toLowerCase();
    const candidate = /^[a-z]/u.test(name) ? name : `tool_${name}`;
    if (toolNamePattern.test(candidate) === false) {
        throw new FrameworkError(
            `generated MCP tool name '${candidate}' is not snake_case — declare a valid @toolMapping name` +
                ` for '${methodName}'`
        );
    }
    return candidate;
}

/**
 * Reads the tool metadata recorded by {@link toolMapping}.
 *
 * @param target - The decorated class constructor or instance.
 * @param methodName - The decorated method name.
 * @returns The metadata, or `undefined` when the method is not a tool.
 *
 * @example
 * ```ts
 * const metadata = getToolMapping(OrdersController.prototype, 'getOrder');
 * ```
 */
export function getToolMapping(target: unknown, methodName: string): ToolMappingMetadata | undefined {
    return toolMappingSpec.of(target, methodName);
}
