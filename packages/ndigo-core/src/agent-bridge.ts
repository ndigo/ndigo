/**
 * The agent-bridge contract: the neutral vocabulary for exposing application
 * tools to an agent host, and the in-page bridge surface a complete adapter
 * provides.
 *
 * The browser implementation today is the WebMCP adapter in
 * `@ndigo/view-webcomponent`; the planned UI SDK adapter implements the same
 * types, so application code written against this contract survives the swap.
 * Adapters map the host's own shapes onto these — the contract stays stable
 * while hosts come and go.
 */

/**
 * Safety hints understood by agent hosts.
 *
 * @example
 * ```ts
 * const annotations: AgentToolAnnotations = { readOnlyHint: true };
 * ```
 */
export interface AgentToolAnnotations {
    /** The tool only reads state. */
    readonly readOnlyHint?: boolean;
    /** The output contains third-party or user content. */
    readonly untrustedContentHint?: boolean;
    /** The action is significant or hard to reverse. */
    readonly consequentialHint?: boolean;
    /** Repeating the call with the same arguments is safe. */
    readonly idempotentHint?: boolean;
    /** The tool exists for developer tooling only. */
    readonly debugging?: boolean;
}

/**
 * A tool an agent host can call.
 *
 * @example
 * ```ts
 * const tool: AgentTool = {
 *     name: 'search-orders',
 *     description: 'Search orders by customer id',
 *     inputSchema: { type: 'object', properties: { customerId: { type: 'string' } } },
 *     execute: async (args, context) => ({ orders: [] }),
 * };
 * ```
 */
export interface AgentTool {
    /** Tool name (unique per host and origin). */
    readonly name: string;
    /** What the tool does and when to use it. */
    readonly description: string;
    /** JSON Schema for the arguments. */
    readonly inputSchema: Record<string, unknown>;
    /** Executes the tool; the context carries the cancellation signal. */
    readonly execute: (
        args: Record<string, unknown>,
        context: { readonly signal: AbortSignal }
    ) => unknown | Promise<unknown>;
    /** Safety hints. */
    readonly annotations?: AgentToolAnnotations;
    /** Origins allowed to see and execute the tool, when the host scopes them. */
    readonly exposedTo?: readonly string[];
}

/**
 * A tool result reporting a policy refusal as data. Mirrors the MCP `isError`
 * result shape so a host or agent can read the refusal without an exception.
 *
 * @example
 * ```ts
 * const denied: AgentToolDeniedResult = {
 *     isError: true,
 *     content: [{ type: 'text', text: 'Order changes require approval.' }],
 * };
 * ```
 */
export interface AgentToolDeniedResult {
    /** Always `true` — the call was refused by policy, not a crash. */
    readonly isError: true;
    /** Text content blocks carrying the agent-readable refusal reason. */
    readonly content: readonly { readonly type: 'text'; readonly text: string }[];
}

/**
 * The outcome of a tool registration; `supported` is false when the host is absent.
 *
 * @example
 * ```ts
 * const registration: AgentToolRegistration = { supported: true, dispose: () => {} };
 * ```
 */
export interface AgentToolRegistration {
    /** Whether the host was available and the tools registered. */
    readonly supported: boolean;
    /** Unregisters the tools by cancelling the adapter's internal registration (never a caller-supplied signal). */
    dispose(): void;
}

/**
 * Options for {@link AgentToolHost.registerTools}.
 *
 * @example
 * ```ts
 * const host = new AgentHost();
 * const registration = await host.registerTools(tools, { signal: controller.signal });
 * ```
 */
export interface AgentToolHostOptions {
    /** External cancellation signal; aborting it cancels the registration, but it stays caller-owned — `dispose()` unregisters tools without aborting this signal. */
    readonly signal?: AbortSignal;
}

/**
 * The host-side registration contract: any agent host an adapter can register
 * tools with — the browser's model context today, a UI SDK bridge later.
 *
 * @example
 * ```ts
 * const host: AgentToolHost = {
 *     registerTools: async (tools) => ({ supported: true, dispose: () => {} }),
 * };
 * ```
 */
export interface AgentToolHost {
    /**
     * Registers the tools with the host.
     *
     * @param tools - The tools to register.
     * @param options - Optional external cancellation signal.
     * @returns The registration handle; `dispose()` unregisters the tools.
     */
    registerTools(tools: readonly AgentTool[], options?: AgentToolHostOptions): Promise<AgentToolRegistration>;
}

/**
 * An entity an agent can see in {@link AgentBridge.snapshot}.
 *
 * `ref` is the stable identity (it must be unique within a snapshot). `label`
 * is the human-readable name used for text matching and label references.
 * `component` is an app-defined kind — a custom-element tag, a controller, or
 * a plain element role such as `incident-row` — and is matched exactly by
 * `query.kind`; it does not need to correspond to a DOM tag. `value` is the
 * entity's public, JSON-serializable state (a scalar or a structured record);
 * it is returned by `query` matches but never searched by `query.text`.
 * `items` belongs to entities with a **closed set of selectable choices**
 * (select, radio group, listbox, combobox) — never use it for arbitrary tags,
 * statuses, or other informational metadata; omit it when the entity has no
 * closed choices.
 *
 * @example
 * ```ts
 * const entity: AgentEntity = {
 *     ref: 'order:1234',
 *     component: 'order-card',
 *     label: 'Order 1234',
 *     value: { id: '1234', status: 'open', total: 42 },
 *     actions: ['cancel'],
 * };
 * ```
 */
export interface AgentEntity {
    /** Stable reference used in {@link AgentStep.ref}; unique within a snapshot. */
    readonly ref: string;
    /** App-defined component kind (a tag name or a logical kind such as `incident-row`). */
    readonly component?: string;
    /** Accessible name, matched case-insensitively (trimmed) by label references. */
    readonly label?: string;
    /** Public JSON-serializable value (scalar or structured record); not searched by `query.text`. */
    readonly value?: unknown;
    /** Action names the entity accepts; an action outside this list fails `act`. */
    readonly actions?: readonly string[];
    /** Closed set of selectable choices; omit for entities with no closed choices. */
    readonly items?: readonly AgentItem[];
}

/**
 * One step of {@link AgentBridge.act}.
 *
 * @example
 * ```ts
 * const step: AgentStep = { ref: 'order:1234', action: 'cancel', args: ['reason'] };
 * ```
 */
export interface AgentStep {
    /**
     * The entity's exact `ref` (preferred), or its `label` matched trimmed and
     * case-insensitively when exactly one entity has that label. A reference
     * matching no entity or several entities fails the step.
     */
    readonly ref: string;
    /** The action name, which must appear in the entity's `actions` list. */
    readonly action: string;
    /** Positional arguments forwarded to the action handler. */
    readonly args?: readonly unknown[];
}

/**
 * The result of {@link AgentBridge.act}.
 *
 * Steps apply in order and stop at the first failure; earlier steps remain
 * applied (there is no rollback). `failedStep` is the zero-based index of the
 * failing step, including a malformed step object at that index, and is
 * omitted only when the argument itself is not an array (so no step exists) or
 * when `ok` is true. An action that throws is a bug and rejects `act`; return
 * a non-empty error string from the action handler to report a refusal.
 *
 * @example
 * ```ts
 * const result: AgentActResult = { ok: true };
 * ```
 */
export interface AgentActResult {
    /** Whether every step applied. */
    readonly ok: boolean;
    /** Why the failed step failed (`ok: false`); a refusal string returned by the action handler or a bridge validation error. */
    readonly error?: string;
    /** Zero-based index of the failed step (`ok: false`); omitted only when `steps` is not an array. */
    readonly failedStep?: number;
}

/**
 * An item of a closed-choice entity's `items` list.
 *
 * Both `value` and `label` are searchable by `query.text`; `value` is the
 * choice identifier handed to the action, while `label` is its human-readable
 * text (defaults to `value` when omitted).
 *
 * @example
 * ```ts
 * const item: AgentItem = { value: 'eu-west', label: 'EU West' };
 * ```
 */
export interface AgentItem {
    /** The item's value, used by the action and searched by `query.text`. */
    readonly value: string;
    /** The human-readable label searched by `query.text`; defaults to `value` when omitted. */
    readonly label?: string;
}

/**
 * A filter for {@link AgentBridge.query}.
 *
 * All fields are optional, so `{}` is valid and matches every entity. `within`
 * resolves to one entity by exact `ref` or by trimmed case-insensitive `label`;
 * no match or several label matches makes the query unservable (`{ error }`).
 * `text` is split on whitespace; every token must match a whole word
 * (Unicode letter/number boundaries, case-insensitive) in the entity's `label`
 * or in an item's `label`/`value` — AND across tokens, never OR. Entity `value`
 * and `component` are not searched. `kind` is an exact, case-sensitive match
 * on `component`. Unknown fields, non-string fields, blank `text`/`kind`/`within`,
 * or an unresolved/ambiguous `within` return `{ error: string }`; a valid
 * query with no matches returns `[]`.
 *
 * @example
 * ```ts
 * const query: AgentQuery = { text: 'order', kind: 'order-card' };
 * ```
 */
export interface AgentQuery {
    /**
     * Restricts candidates to the one entity with this exact ref, or with this
     * trimmed case-insensitive label when no ref matches; unresolved or
     * ambiguous scopes return `{ error }`.
     */
    readonly within?: string;
    /** Whitespace-separated tokens matched as whole words (AND, case-insensitive) in labels and item labels/values. */
    readonly text?: string;
    /** Exact case-sensitive component kind filter. */
    readonly kind?: string;
}

/**
 * A match returned by {@link AgentBridge.query}: a projection of the matching
 * entity. `value` carries the entity's public value so an agent does not need
 * a follow-up `snapshot()` call; `items` is present only for closed-choice
 * entities.
 *
 * @example
 * ```ts
 * const match: AgentQueryMatch = { ref: 'order:1234', label: 'Order 1234', value: { status: 'open' } };
 * ```
 */
export interface AgentQueryMatch {
    /** The matched entity's ref. */
    readonly ref: string;
    /** The entity's label, when it has one. */
    readonly label?: string;
    /** The entity's public value, when defined (scalar or structured record). */
    readonly value?: unknown;
    /** The entity's closed-choice items, when it has them. */
    readonly items?: readonly AgentItem[];
}

/**
 * The in-page agent bridge: what a complete adapter (the planned UI SDK
 * adapter included) provides. The read and act verbs let an agent inspect and
 * operate the page's entities; {@link AgentToolHost.registerTools} exposes the
 * same page as callable tools.
 *
 * @example
 * ```ts
 * const entities = bridge.snapshot();
 * const matches = bridge.query({ text: 'order' });
 * const result = await bridge.act([{ ref: 'order:1234', action: 'cancel' }]);
 * ```
 */
export interface AgentBridge extends AgentToolHost {
    /** Lists the entities an agent can see right now (refs unique within the list). */
    snapshot(): readonly AgentEntity[];
    /**
     * Finds entities by label, item labels/values, or component kind.
     *
     * @param query - The filter constraining the search; see {@link AgentQuery}.
     * @returns The matching entities in snapshot order, or an `{ error }` payload when the query itself is unservable (malformed fields, blank text, unresolved/ambiguous `within`).
     */
    query(query: AgentQuery): readonly AgentQueryMatch[] | { readonly error: string };
    /**
     * Applies steps in order through the entities' action APIs, stopping at the
     * first failure; earlier steps remain applied (no rollback). Returns
     * `{ ok: false, error, failedStep }` for ref, action, validation, or
     * handler-string refusals; a thrown handler error rejects.
     *
     * @param steps - The ordered steps to apply.
     * @returns The outcome; `ok` is false when a step failed.
     */
    act(steps: readonly AgentStep[]): Promise<AgentActResult>;
}
