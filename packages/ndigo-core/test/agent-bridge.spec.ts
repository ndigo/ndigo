/**
 * AgentBridge reference implementation conformance: snapshot projection,
 * query matching/error rules, ref/label resolution, sequential act outcomes,
 * and tool-host delegation.
 */
import { describe, expect, test } from 'vitest';
import { createAgentBridge } from '../src/agent-bridge-reference';
import type {
    AgentActResult,
    AgentBridgeRuntime,
    AgentEntity,
    AgentQuery,
    AgentQueryMatch,
    AgentTool,
    AgentToolHost,
} from '../src/index';

interface Fixture {
    readonly bridge: ReturnType<typeof createAgentBridge>;
    readonly loading: { value: string };
    readonly applied: string[];
}

function createFixture(runtime: Partial<AgentBridgeRuntime> = {}): Fixture {
    const loading = { value: 'Apollo' };
    const applied: string[] = [];
    const entities = (): readonly AgentEntity[] => [
        {
            ref: 'project:name',
            component: 'text-input',
            label: 'Project name',
            value: loading.value,
            actions: ['setValue', 'refuse'],
        },
        {
            ref: 'order:1234',
            component: 'order-card',
            label: 'Order 1234',
            value: { status: 'open', total: 42 },
            actions: ['cancel'],
        },
        {
            ref: 'status:select',
            component: 'select',
            label: 'Status',
            value: 'open',
            actions: ['setStatus'],
            items: [{ value: 'open', label: 'Open' }, { value: 'closed', label: 'Closed' }, { value: 'archived' }],
        },
        { ref: 'reorder:panel', component: 'panel', label: 'Reorder panel', actions: [] },
        { ref: 'duplicate:one', component: 'row', label: 'Duplicate Row', actions: [] },
        { ref: 'duplicate:two', component: 'row', label: '  duplicate row ', actions: [] },
    ];
    const bridge = createAgentBridge({
        entities,
        apply: (entity, action, args) => {
            applied.push(`${entity.ref}:${action}:${args.map(String).join(',')}`);
            if (action === 'refuse') return 'policy denied';
            if (action === 'setValue') loading.value = String(args[0]);
            return undefined;
        },
        ...runtime,
    });
    return { bridge, loading, applied };
}

function queryOk(result: readonly AgentQueryMatch[] | { readonly error: string }): readonly AgentQueryMatch[] {
    if ('error' in result) throw new Error(`expected matches, received error: ${result.error}`);
    return result;
}

describe('createAgentBridge: snapshot and query', () => {
    test('projects snapshot matches with value and closed-choice items', () => {
        const { bridge } = createFixture();
        expect(bridge.snapshot().map((entity) => entity.ref)).toEqual([
            'project:name',
            'order:1234',
            'status:select',
            'reorder:panel',
            'duplicate:one',
            'duplicate:two',
        ]);

        const matches = queryOk(bridge.query({}));
        expect(matches).toHaveLength(6);
        expect(matches[0]).toEqual({ ref: 'project:name', label: 'Project name', value: 'Apollo' });
        expect(matches[1]).toEqual({
            ref: 'order:1234',
            label: 'Order 1234',
            value: { status: 'open', total: 42 },
        });
        expect(matches[2]).toEqual({
            ref: 'status:select',
            label: 'Status',
            value: 'open',
            items: [{ value: 'open', label: 'Open' }, { value: 'closed', label: 'Closed' }, { value: 'archived' }],
        });
        expect('items' in (matches[0] ?? {})).toBe(false);
    });

    test('matches whitespace-separated tokens as whole words (AND, case-insensitive)', () => {
        const { bridge } = createFixture();
        expect(queryOk(bridge.query({ text: 'ORDER' })).map((match) => match.ref)).toEqual(['order:1234']);
        expect(queryOk(bridge.query({ text: 'project 1234' }))).toEqual([]);
        expect(queryOk(bridge.query({ text: 'project   NAME' })).map((match) => match.ref)).toEqual(['project:name']);
        // Whole word: `order` must not match inside `reorder`.
        expect(queryOk(bridge.query({ text: 'order' })).map((match) => match.ref)).toEqual(['order:1234']);
        // Entity value is not searched, only labels and item labels/values.
        expect(queryOk(bridge.query({ text: 'Apollo' }))).toEqual([]);
        expect(queryOk(bridge.query({ text: '42' }))).toEqual([]);
        expect(queryOk(bridge.query({ text: 'status open' })).map((match) => match.ref)).toEqual(['status:select']);
        expect(queryOk(bridge.query({ text: 'archived' })).map((match) => match.ref)).toEqual(['status:select']);
        expect(queryOk(bridge.query({ text: 'closed' })).map((match) => match.ref)).toEqual(['status:select']);
    });

    test('filters by exact component kind and resolves within by ref or trimmed label', () => {
        const { bridge } = createFixture();
        expect(queryOk(bridge.query({ kind: 'order-card' })).map((match) => match.ref)).toEqual(['order:1234']);
        expect(queryOk(bridge.query({ kind: 'ORDER-CARD' }))).toEqual([]);
        expect(queryOk(bridge.query({ within: 'project:name' })).map((match) => match.ref)).toEqual(['project:name']);
        expect(queryOk(bridge.query({ within: '  PROJECT NAME  ' })).map((match) => match.ref)).toEqual([
            'project:name',
        ]);
        expect(queryOk(bridge.query({ within: 'project:name', kind: 'order-card' }))).toEqual([]);
        expect(bridge.query({ within: 'Duplicate Row' })).toEqual({
            error: "query.within 'Duplicate Row' is ambiguous: 2 entities match",
        });
        expect(bridge.query({ within: 'missing' })).toEqual({
            error: "query.within 'missing' matched no entity",
        });
    });

    test('returns error payloads for malformed or blank queries', () => {
        const { bridge } = createFixture();
        expect(bridge.query(null as unknown as AgentQuery)).toEqual({ error: 'query must be an object' });
        expect(bridge.query([] as unknown as AgentQuery)).toEqual({ error: 'query must be an object' });
        expect(bridge.query({ extra: true } as unknown as AgentQuery)).toEqual({
            error: "query has unknown field 'extra'",
        });
        expect(bridge.query({ text: 42 } as unknown as AgentQuery)).toEqual({
            error: 'query.text must be a string',
        });
        expect(bridge.query({ kind: 'order-card', within: null } as unknown as AgentQuery)).toEqual({
            error: 'query.within must be a string',
        });
        expect(bridge.query({ text: '   ' })).toEqual({ error: 'query.text must not be blank' });
        expect(bridge.query({ kind: '  ' })).toEqual({ error: 'query.kind must not be blank' });
        expect(bridge.query({ within: '  ' })).toEqual({ error: 'query.within must not be blank' });
    });
});

describe('createAgentBridge: act', () => {
    test('applies steps sequentially and resolves refs by exact ref or trimmed label', async () => {
        const { bridge, loading, applied } = createFixture();
        expect(await bridge.act([])).toEqual({ ok: true });
        expect(
            await bridge.act([
                { ref: 'project:name', action: 'setValue', args: ['Atlas'] },
                { ref: '  PROJECT NAME ', action: 'setValue', args: ['Orion'] },
                { ref: 'order:1234', action: 'cancel' },
            ])
        ).toEqual({ ok: true });
        expect(loading.value).toBe('Orion');
        expect(applied).toEqual(['project:name:setValue:Atlas', 'project:name:setValue:Orion', 'order:1234:cancel:']);
    });

    test('stops at the first failure and leaves earlier steps applied', async () => {
        const { bridge, loading, applied } = createFixture();
        const result = await bridge.act([
            { ref: 'project:name', action: 'setValue', args: ['Atlas'] },
            { ref: 'project:name', action: 'refuse' },
            { ref: 'order:1234', action: 'cancel' },
        ]);
        expect(result).toEqual({ ok: false, error: 'policy denied', failedStep: 1 });
        expect(loading.value).toBe('Atlas');
        expect(applied).toEqual(['project:name:setValue:Atlas', 'project:name:refuse:']);
    });

    test('reports unresolved, ambiguous, missing-action, and malformed steps by index', async () => {
        const { bridge } = createFixture();
        expect(await bridge.act([{ ref: 'missing', action: 'cancel' }])).toEqual({
            ok: false,
            error: "no entity 'missing'",
            failedStep: 0,
        });
        expect(await bridge.act([{ ref: 'Duplicate Row', action: 'cancel' }])).toEqual({
            ok: false,
            error: "ambiguous ref 'Duplicate Row': 2 entities match",
            failedStep: 0,
        });
        expect(await bridge.act([{ ref: 'order:1234', action: 'setValue' }])).toEqual({
            ok: false,
            error: "no action 'setValue' on entity 'order:1234'",
            failedStep: 0,
        });

        const malformed = await bridge.act([{ ref: 'order:1234' } as never]);
        expect(malformed).toMatchObject({ ok: false, failedStep: 0 });
        const missingRef = await bridge.act([{ ref: '   ', action: 'cancel' }]);
        expect(missingRef).toMatchObject({ ok: false, failedStep: 0 });
        const badArgs = await bridge.act([{ ref: 'order:1234', action: 'cancel', args: 'no' as never }]);
        expect(badArgs).toMatchObject({ ok: false, failedStep: 0 });
        const secondBad = await bridge.act([
            { ref: 'order:1234', action: 'cancel' },
            null as never,
            { ref: 'project:name', action: 'setValue' },
        ]);
        expect(secondBad).toMatchObject({ ok: false, failedStep: 1 });

        expect(await bridge.act(null as never)).toEqual({ ok: false, error: 'act steps must be an array' });
    });

    test('rejects when the application action throws a bug', async () => {
        const { bridge } = createFixture({
            apply: () => {
                throw new Error('boom');
            },
        });
        await expect(bridge.act([{ ref: 'order:1234', action: 'cancel' }])).rejects.toThrow('boom');
    });
});

describe('createAgentBridge: registration', () => {
    test('delegates registerTools to the optional host, or reports unsupported', async () => {
        const standalone = createFixture().bridge;
        const unsupported = await standalone.registerTools([]);
        expect(unsupported.supported).toBe(false);
        unsupported.dispose(); // no-op

        const registered: AgentTool[] = [];
        const host: AgentToolHost = {
            registerTools: async (tools) => {
                registered.push(...tools);
                return {
                    supported: true,
                    dispose: () => {
                        registered.length = 0;
                    },
                };
            },
        };
        const bridged = createFixture({ toolHost: host }).bridge;
        const tool: AgentTool = {
            name: 'set_name',
            description: 'Set the project name.',
            inputSchema: { type: 'object', properties: { value: { type: 'string' } } },
            execute: () => undefined,
        };
        const registration = await bridged.registerTools([tool]);
        expect(registration.supported).toBe(true);
        expect(registered).toEqual([tool]);
        registration.dispose();
        expect(registered).toEqual([]);
    });

    test('rejects a runtime missing its callbacks', () => {
        expect(() => createAgentBridge({} as never)).toThrow(/runtime\.entities\(\) and runtime\.apply\(\)/u);
    });
});

test('AgentActResult remains assignable from a plain outcome', () => {
    const result: AgentActResult = { ok: true };
    expect(result).toEqual({ ok: true });
});
