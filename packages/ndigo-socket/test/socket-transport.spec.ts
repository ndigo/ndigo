/**
 * The public transport seam: WHATWG `WebSocket` default, Node-only upgrade
 * headers (undici's options object in the protocols slot).
 */
// @vitest-environment node
import { describe, expect, test } from 'vitest';
import { createWebSocketTransport } from '../src/index';

describe('createWebSocketTransport', () => {
    test('without headers it constructs the plain WHATWG WebSocket', () => {
        const captured: unknown[][] = [];
        const original = globalThis.WebSocket;
        globalThis.WebSocket = class {
            constructor(...args: unknown[]) {
                captured.push(args);
            }
        } as unknown as typeof WebSocket;
        try {
            const transport = createWebSocketTransport('wss://relay.example.test/ws');
            expect(transport).toBeInstanceOf(globalThis.WebSocket);
            expect(captured).toEqual([['wss://relay.example.test/ws', undefined]]);
        } finally {
            globalThis.WebSocket = original;
        }
    });

    test('passes Node upgrade headers through the options object', () => {
        const captured: unknown[][] = [];
        const original = globalThis.WebSocket;
        globalThis.WebSocket = class {
            constructor(...args: unknown[]) {
                captured.push(args);
            }
        } as unknown as typeof WebSocket;
        try {
            const transport = createWebSocketTransport('wss://relay.example.test/ws', {
                protocols: 'v1.chat',
                headers: { cookie: '__Host-ndigo-session=abc' },
            });
            expect(transport).toBeInstanceOf(globalThis.WebSocket);
            expect(captured).toEqual([
                [
                    'wss://relay.example.test/ws',
                    { protocols: 'v1.chat', headers: { cookie: '__Host-ndigo-session=abc' } },
                ],
            ]);
        } finally {
            globalThis.WebSocket = original;
        }
    });

    test('the real Node WebSocket accepts the headers options form', () => {
        // Node ≥24 (undici) accepts the options object — no TypeError, no
        // cast needed by the caller. Constructing against a dead port fails
        // asynchronously (events), never synchronously.
        const transport = createWebSocketTransport('ws://127.0.0.1:1', {
            headers: { cookie: '__Host-ndigo-session=abc' },
        });
        expect(typeof transport.send).toBe('function');
        transport.close();
    });

    test('a runtime whose WebSocket rejects the options form gets a clear error', () => {
        const original = globalThis.WebSocket;
        globalThis.WebSocket = class {
            constructor(_url: string, _protocols?: string | string[]) {
                throw new TypeError("Failed to construct 'WebSocket': The protocols argument is invalid");
            }
        } as unknown as typeof WebSocket;
        try {
            expect(() => createWebSocketTransport('wss://relay.example.test/ws', { headers: { cookie: 'x' } })).toThrow(
                /Node-only/
            );
        } finally {
            globalThis.WebSocket = original;
        }
    });
});
