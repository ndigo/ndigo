/**
 * Neutral RecordingAgentToolHost: registrations, calls, signals, duplicates,
 * and slow-host registration.
 */
import { createAgentBridge, type AgentTool } from '@ndigo/core';
import { describe, expect, test } from 'vitest';
import { RecordingAgentToolHost } from '../src/agent-tool-host';

function echoTool(name = 'echo'): AgentTool {
    return {
        name,
        description: 'Echo a value.',
        inputSchema: { type: 'object', properties: { value: { type: 'string' } } },
        execute: (args) => args['value'],
    };
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
    let resolve: () => void = () => undefined;
    const promise = new Promise<void>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

describe('RecordingAgentToolHost', () => {
    test('registers tools, records calls, and disposes registrations idempotently', async () => {
        const host = new RecordingAgentToolHost();
        expect(host.tools.size).toBe(0);
        expect(host.registrations).toEqual([]);
        expect(host.calls).toEqual([]);

        const registration = await host.registerTools([echoTool()]);
        expect(registration.supported).toBe(true);
        expect(host.tools.has('echo')).toBe(true);
        expect(host.registrations).toHaveLength(1);
        expect(host.registrations[0]?.active).toBe(true);

        await expect(host.call('echo', { value: 'ok' })).resolves.toBe('ok');
        expect(host.calls).toHaveLength(1);
        expect(host.calls[0]).toMatchObject({ name: 'echo', args: { value: 'ok' }, result: 'ok' });
        expect(host.calls[0]?.signal).toBeInstanceOf(AbortSignal);

        registration.dispose();
        registration.dispose();
        expect(host.tools.size).toBe(0);
        expect(host.registrations[0]?.active).toBe(false);
        await expect(host.call('echo')).rejects.toThrow("Agent tool 'echo' is not registered");
    });

    test('rejects duplicate active names and removes only the disposed registration tools', async () => {
        const host = new RecordingAgentToolHost();
        await host.registerTools([echoTool('one')]);
        const second = await host.registerTools([echoTool('two')]);

        await expect(host.registerTools([echoTool('one')])).rejects.toThrow("Agent tool 'one' is already registered");
        await expect(host.registerTools([echoTool('three'), echoTool('three')])).rejects.toThrow(
            "Agent tool 'three' is already registered"
        );

        expect([...host.tools.keys()]).toEqual(['one', 'two']);
        second.dispose();
        expect([...host.tools.keys()]).toEqual(['one']);
    });

    test('honors registration signals without aborting the caller signal on dispose', async () => {
        const host = new RecordingAgentToolHost();
        const controller = new AbortController();
        const registration = await host.registerTools([echoTool()], { signal: controller.signal });

        expect(host.tools.has('echo')).toBe(true);
        registration.dispose();
        expect(controller.signal.aborted).toBe(false);
        expect(host.registrations[0]?.active).toBe(false);

        const aborting = new AbortController();
        await host.registerTools([echoTool('echo_abort')], { signal: aborting.signal });
        expect(host.tools.has('echo_abort')).toBe(true);
        aborting.abort();
        expect(host.tools.has('echo_abort')).toBe(false);
        expect(host.registrations[1]?.active).toBe(false);
        expect(host.registrations[1]?.options.signal).toBe(aborting.signal);
    });

    test('registers nothing for an already-aborted signal and returns a supported no-op handle', async () => {
        let beforeRegisterCalls = 0;
        const host = new RecordingAgentToolHost({
            beforeRegister: async () => {
                beforeRegisterCalls += 1;
            },
        });
        const aborted = new AbortController();
        aborted.abort('cancelled');

        const registration = await host.registerTools([echoTool()], { signal: aborted.signal });

        expect(registration.supported).toBe(true);
        expect(host.tools.size).toBe(0);
        expect(beforeRegisterCalls).toBe(0);
        expect(host.registrations[0]?.active).toBe(false);
        expect(aborted.signal.aborted).toBe(true);
        expect(() => registration.dispose()).not.toThrow();
    });

    test('supports a slow-host hook and cancels a registration aborted while pending', async () => {
        const gate = deferred();
        let beforeRegisterCalls = 0;
        const host = new RecordingAgentToolHost({
            beforeRegister: async () => {
                beforeRegisterCalls += 1;
                await gate.promise;
            },
        });
        const controller = new AbortController();
        const pending = host.registerTools([echoTool()], { signal: controller.signal });
        expect(beforeRegisterCalls).toBe(1);
        expect(host.tools.size).toBe(0);

        controller.abort();
        gate.resolve();
        const registration = await pending;
        expect(registration.supported).toBe(true);
        expect(host.tools.size).toBe(0);
        expect(host.registrations[0]?.active).toBe(false);
    });

    test('acts as the tool host for createAgentBridge', async () => {
        const host = new RecordingAgentToolHost();
        const bridge = createAgentBridge({
            entities: () => [],
            apply: () => undefined,
            toolHost: host,
        });
        const tool = echoTool();
        const controller = new AbortController();

        const registration = await bridge.registerTools([tool], { signal: controller.signal });

        expect(host.tools.get('echo')).toBe(tool);
        expect(host.registrations[0]?.options.signal).toBe(controller.signal);
        expect(host.registrations[0]?.active).toBe(true);
        registration.dispose();
        expect(host.tools.size).toBe(0);
    });

    test('forwards the call signal and records errors thrown by tools', async () => {
        const host = new RecordingAgentToolHost();
        let seen: AbortSignal | undefined;
        await host.registerTools([
            {
                name: 'inspect_signal',
                description: 'Inspect the call signal.',
                inputSchema: { type: 'object' },
                execute: (_args, context) => {
                    seen = context.signal;
                    throw new Error('boom');
                },
            },
        ]);
        const controller = new AbortController();

        await expect(host.call('inspect_signal', {}, { signal: controller.signal })).rejects.toThrow('boom');
        expect(seen).toBe(controller.signal);
        expect(host.calls[0]).toMatchObject({ name: 'inspect_signal', args: {} });
        const error = host.calls[0]?.error;
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toBe('boom');
    });
});
