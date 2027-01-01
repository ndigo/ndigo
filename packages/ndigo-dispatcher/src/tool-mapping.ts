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

/**
 * Who may call a tool linked to an MCP App UI (`McpUiToolMeta.visibility`).
 *
 * @example
 * ```ts
 * const visibility: ToolMappingVisibility = 'app';
 * ```
 */
export type ToolMappingVisibility = 'model' | 'app';

/**
 * MCP Apps link metadata on a tool (`McpUiToolMeta`).
 *
 * @example
 * ```ts
 * const ui: ToolMappingUI = { resourceUri: 'ui://orders/catalogue', visibility: ['model', 'app'] };
 * ```
 */
export interface ToolMappingUI {
    /** The `ui://` resource rendered by the host. */
    readonly resourceUri: string;
    /** Who may call the tool; omit for the host default (`model` and `app`). */
    readonly visibility?: readonly ToolMappingVisibility[];
}

/**
 * The `ui` option of `@toolMapping`: a resource URI string, or an object
 * carrying the tool's `visibility` beside the URI. CSP and permissions are
 * SEP-1865 resource metadata and belong on `createUiResource`, not here.
 *
 * @example
 * ```ts
 * const ui: ToolMappingUIInput = { resourceUri: 'ui://orders/catalogue', visibility: ['app'] };
 * ```
 */
export type ToolMappingUIInput = string | ToolMappingUI;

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
     * MCP Apps link rendered by the host after the call. A string is the
     * `ui://` resource URI; an object adds the tool-side `visibility` list.
     * Projected as `_meta.ui` (`resourceUri` and optional `visibility`).
     */
    readonly ui?: ToolMappingUIInput;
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
    validateUi(options.ui);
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

function validateUi(ui: ToolMappingUIInput | undefined): void {
    if (ui === undefined) return;
    const value = typeof ui === 'string' ? { resourceUri: ui } : ui;
    if (
        typeof value !== 'object' ||
        value === null ||
        Array.isArray(value) ||
        typeof value.resourceUri !== 'string' ||
        !isUiResourceUri(value.resourceUri)
    ) {
        throw new TypeError(
            `@toolMapping ui must be a ui:// resource URI or { resourceUri, visibility } — received '${String(ui)}'.`
        );
    }
    if (typeof ui === 'object') {
        for (const key of Object.keys(ui)) {
            if (key === 'resourceUri' || key === 'visibility') continue;
            if (key === 'csp' || key === 'permissions') {
                throw new TypeError(
                    `@toolMapping ui.${key} is SEP-1865 resource metadata — declare it on createUiResource(...), ` +
                        'not on the tool link.'
                );
            }
            throw new TypeError(
                `@toolMapping ui has unsupported option '${key}' — expected resourceUri and optional visibility.`
            );
        }
        if (value.visibility !== undefined) {
            if (
                !Array.isArray(value.visibility) ||
                value.visibility.length === 0 ||
                value.visibility.some((entry) => entry !== 'model' && entry !== 'app')
            ) {
                throw new TypeError(
                    `@toolMapping ui.visibility must be a non-empty array of 'model' and/or 'app' — ` +
                        `received '${String(value.visibility)}'.`
                );
            }
        }
    }
}

function isUiResourceUri(uri: string): boolean {
    // oxlint-disable-next-line eslint/no-control-regex -- allowlist guard for control characters.
    return uri.startsWith('ui://') && uri.length > 'ui://'.length && !/[\s\u0000-\u001F\u007F]/u.test(uri);
}

/**
 * Resolves the MCP Apps link from recorded tool metadata, normalizing a
 * string URI to `{ resourceUri }`.
 *
 * @param metadata - The metadata returned by {@link getToolMapping}.
 * @returns The normalized UI link, or `undefined` when the tool has no UI.
 *
 * @example
 * ```ts
 * const metadata = getToolMapping(OrdersController.prototype, 'listOrders');
 * if (metadata !== undefined) console.log(getToolMappingUI(metadata)?.resourceUri);
 * ```
 */
export function getToolMappingUI(metadata: ToolMappingMetadata): ToolMappingUI | undefined {
    if (metadata.ui === undefined) return undefined;
    return typeof metadata.ui === 'string' ? { resourceUri: metadata.ui } : metadata.ui;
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
