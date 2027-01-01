/**
 * Reference implementation of the neutral {@link AgentBridge} contract. The
 * factory implements the query matching, ref/label resolution, and sequential
 * act semantics once, so an application bridge only supplies its current
 * entity snapshot and applies one action at a time.
 */
import type {
    AgentActResult,
    AgentBridge,
    AgentEntity,
    AgentItem,
    AgentQuery,
    AgentQueryMatch,
    AgentStep,
    AgentToolHost,
    AgentToolHostOptions,
    AgentToolRegistration,
} from './agent-bridge.js';

/**
 * Application callbacks behind {@link createAgentBridge}.
 *
 * @example
 * ```ts
 * const runtime: AgentBridgeRuntime = {
 *     entities: () => [{ ref: 'project:name', component: 'text-input', label: 'Project name', actions: ['setValue'] }],
 *     apply: () => undefined,
 * };
 * ```
 */
export interface AgentBridgeRuntime {
    /**
     * Returns the entities the agent can see right now. `ref` values must be
     * unique; `label` values may repeat, in which case label references are
     * ambiguous and fail.
     *
     * @returns The current entity snapshot.
     */
    entities(): readonly AgentEntity[];
    /**
     * Applies one resolved action. Return `undefined` when applied, or a
     * non-empty error string for a refusal/validation failure; an error string
     * stops the remaining steps with `failedStep` set. Throw only for bugs
     * (`act` rejects).
     *
     * @param entity - The resolved entity from the current snapshot.
     * @param action - The action name (already present in `entity.actions`).
     * @param args - Positional arguments from `AgentStep.args` (empty when omitted).
     * @returns `undefined` on success, or a refusal reason string.
     */
    apply(entity: AgentEntity, action: string, args: readonly unknown[]): void | string | Promise<void | string>;
    /** Optional host that {@link AgentBridge.registerTools} delegates to; absent means unsupported. */
    readonly toolHost?: AgentToolHost;
}

/**
 * Creates the reference {@link AgentBridge} implementation over application
 * callbacks.
 *
 * Query matching, ref/label resolution, and `act` sequencing follow the
 * contract's documented semantics: `{}` matches every entity; `text` tokens
 * are ANDed as case-insensitive whole words across entity labels and item
 * labels/values (not entity `value` or `component`); `within` resolves by exact
 * ref or trimmed case-insensitive label and fails when no or several entities
 * match; `act` applies steps in order, stops at the first failure, leaves
 * earlier steps applied, and reports the zero-based `failedStep` (omitted only
 * when `steps` is not an array).
 *
 * @param runtime - Entity snapshot, action executor, and optional tool host.
 * @returns A complete {@link AgentBridge}.
 * @throws When `entities` or `apply` is not a function.
 *
 * @example
 * ```ts
 * import { createAgentBridge } from '@ndigo/core';
 *
 * let projectName = 'Apollo';
 * const bridge = createAgentBridge({
 *     entities: () => [
 *         {
 *             ref: 'project:name',
 *             component: 'text-input',
 *             label: 'Project name',
 *             value: projectName,
 *             actions: ['setValue'],
 *         },
 *     ],
 *     apply: (_entity, action, args) => {
 *         if (action !== 'setValue') return `no action '${action}'`;
 *         projectName = String(args[0] ?? '');
 *         return undefined;
 *     },
 * });
 * console.log(bridge.snapshot().length); // 1
 * ```
 */
export function createAgentBridge(runtime: AgentBridgeRuntime): AgentBridge {
    if (typeof runtime.entities !== 'function' || typeof runtime.apply !== 'function') {
        throw new TypeError('createAgentBridge requires runtime.entities() and runtime.apply() functions.');
    }
    return {
        snapshot: () => [...runtime.entities()],
        query: (query) => queryEntities(runtime.entities(), query),
        act: (steps) => actSteps(runtime, steps),
        registerTools: (tools, options) => registerThrough(runtime.toolHost, tools, options),
    };
}

function registerThrough(
    host: AgentToolHost | undefined,
    tools: Parameters<AgentToolHost['registerTools']>[0],
    options: AgentToolHostOptions | undefined
): Promise<AgentToolRegistration> {
    if (host === undefined) {
        return Promise.resolve({ supported: false, dispose: () => undefined });
    }
    return host.registerTools(tools, options);
}

const QUERY_FIELDS: ReadonlySet<string> = new Set(['within', 'text', 'kind']);

function queryEntities(
    entities: readonly AgentEntity[],
    query: AgentQuery
): readonly AgentQueryMatch[] | { readonly error: string } {
    if (typeof query !== 'object' || query === null || Array.isArray(query)) {
        return { error: 'query must be an object' };
    }
    for (const key of Object.keys(query)) {
        if (!QUERY_FIELDS.has(key)) return { error: `query has unknown field '${key}'` };
    }
    const within: unknown = query.within;
    const text: unknown = query.text;
    const kind: unknown = query.kind;
    if (within !== undefined && typeof within !== 'string') {
        return { error: 'query.within must be a string' };
    }
    if (text !== undefined && typeof text !== 'string') {
        return { error: 'query.text must be a string' };
    }
    if (kind !== undefined && typeof kind !== 'string') {
        return { error: 'query.kind must be a string' };
    }

    let scope: readonly AgentEntity[] = entities;
    if (within !== undefined) {
        if (within.trim() === '') return { error: 'query.within must not be blank' };
        const resolved = resolveEntity(entities, within);
        if (resolved.kind === 'none') return { error: `query.within '${within}' matched no entity` };
        if (resolved.kind === 'ambiguous') {
            return { error: `query.within '${within}' is ambiguous: ${resolved.count} entities match` };
        }
        scope = [resolved.entity];
    }

    if (kind !== undefined && kind.trim() === '') {
        return { error: 'query.kind must not be blank' };
    }
    let patterns: readonly RegExp[] | undefined;
    if (text !== undefined) {
        const trimmed = text.trim();
        if (trimmed === '') return { error: 'query.text must not be blank' };
        patterns = trimmed.split(/\s+/u).map((token) => wholeWordPattern(token));
    }

    const matches: AgentQueryMatch[] = [];
    for (const entity of scope) {
        if (kind !== undefined && entity.component !== kind) continue;
        if (patterns !== undefined && !matchesText(entity, patterns)) continue;
        matches.push(toMatch(entity));
    }
    return matches;
}

async function actSteps(runtime: AgentBridgeRuntime, steps: readonly AgentStep[]): Promise<AgentActResult> {
    if (!Array.isArray(steps)) {
        return { ok: false, error: 'act steps must be an array' };
    }
    const list = steps as readonly unknown[];
    for (let index = 0; index < list.length; index++) {
        const step = list[index];
        if (!isRecord(step)) return failed(index, 'step must be an object');
        const ref = step['ref'];
        const action = step['action'];
        const args = step['args'];
        if (typeof ref !== 'string' || ref.trim() === '') {
            return failed(index, 'step ref must be a non-empty string');
        }
        if (typeof action !== 'string' || action.trim() === '') {
            return failed(index, 'step action must be a non-empty string');
        }
        if (args !== undefined && !Array.isArray(args)) {
            return failed(index, 'step args must be an array');
        }
        const resolved = resolveEntity(runtime.entities(), ref);
        if (resolved.kind === 'none') return failed(index, `no entity '${ref}'`);
        if (resolved.kind === 'ambiguous') {
            return failed(index, `ambiguous ref '${ref}': ${resolved.count} entities match`);
        }
        const entity = resolved.entity;
        if (entity.actions === undefined || !entity.actions.includes(action)) {
            return failed(index, `no action '${action}' on entity '${entity.ref}'`);
        }
        // oxlint-disable-next-line no-await-in-loop -- steps apply sequentially and stop at the first failure
        const outcome = await runtime.apply(entity, action, Array.isArray(args) ? [...args] : []);
        if (typeof outcome === 'string') return failed(index, outcome);
    }
    return { ok: true };
}

function failed(failedStep: number, error: string): AgentActResult {
    return { ok: false, error, failedStep };
}

type ResolvedEntity =
    | { readonly kind: 'ok'; readonly entity: AgentEntity }
    | { readonly kind: 'none' }
    | { readonly kind: 'ambiguous'; readonly count: number };

function resolveEntity(entities: readonly AgentEntity[], reference: string): ResolvedEntity {
    const exact = entities.filter((entity) => entity.ref === reference);
    if (exact.length === 1) return { kind: 'ok', entity: exact[0] as AgentEntity };
    if (exact.length > 1) return { kind: 'ambiguous', count: exact.length };

    const needle = reference.trim().toLowerCase();
    if (needle === '') return { kind: 'none' };
    const labels = entities.filter(
        (entity) => entity.label !== undefined && entity.label.trim().toLowerCase() === needle
    );
    if (labels.length === 1) return { kind: 'ok', entity: labels[0] as AgentEntity };
    if (labels.length > 1) return { kind: 'ambiguous', count: labels.length };
    return { kind: 'none' };
}

function toMatch(entity: AgentEntity): AgentQueryMatch {
    return {
        ref: entity.ref,
        ...(entity.label === undefined ? {} : { label: entity.label }),
        ...(entity.value === undefined ? {} : { value: entity.value }),
        ...(entity.items === undefined ? {} : { items: entity.items.map(copyItem) }),
    };
}

function copyItem(item: AgentItem): AgentItem {
    return { value: item.value, ...(item.label === undefined ? {} : { label: item.label }) };
}

function matchesText(entity: AgentEntity, patterns: readonly RegExp[]): boolean {
    const texts: string[] = [];
    if (entity.label !== undefined) texts.push(entity.label);
    for (const item of entity.items ?? []) {
        if (item.label !== undefined) texts.push(item.label);
        texts.push(item.value);
    }
    return patterns.every((pattern) => texts.some((text) => pattern.test(text)));
}

function wholeWordPattern(token: string): RegExp {
    // A token matches only when neither adjacent character is a Unicode
    // letter or number, so `order` matches "Order 42" and "order-card" but not
    // "reorder".
    return new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(token)}(?![\\p{L}\\p{N}])`, 'iu');
}

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
