// @vitest-environment node
import { describe, test, expect } from 'vitest';
import { parameters, requestMapping, socketMapping, socketSessionValue, type SocketSession } from '@ndigo/dispatcher';
import { bootNodeApp, SocketTestClient, startNodeServer } from '../src/index';

/** Socket endpoints exercised over the app's real ephemeral server. */
@requestMapping('/ws')
class EchoController {
    @socketMapping('/echo')
    @parameters({ session: socketSessionValue('session') })
    async *echo(session: SocketSession): AsyncGenerator<string> {
        yield `session:${session.cookies['session'] ?? 'anonymous'}`;
        for await (const message of session.messages) {
            yield `echo:${String(message)}`;
        }
    }

    @socketMapping('/reject')
    @parameters({ session: socketSessionValue('session') })
    async *reject(session: SocketSession): AsyncGenerator<string> {
        if (session.cookies['session'] !== 'valid') {
            session.close(1008, 'unauthenticated');
            return;
        }
        yield 'accepted';
    }
}

describe('SocketTestClient', () => {
    test('carries cookies, receives the snapshot, sends a message, and closes', async () => {
        const app = bootNodeApp([EchoController], { properties: { 'server.port': 0 } });
        const server = await startNodeServer(app);

        try {
            const socket = await SocketTestClient.connect(`ws://${server.origin}/ws/echo`, {
                cookies: { session: 'token-1' },
            });

            // The handler saw the handshake cookie and sent its snapshot.
            expect(await socket.nextMessage()).toBe('session:token-1');

            socket.send('hello');
            expect(await socket.nextMessage()).toBe('echo:hello');

            socket.close(1000, 'done');
            const info = await socket.closed;
            expect(info.code).toBe(1000);
        } finally {
            await server.close();
            app.close();
        }
    });

    test('a handler can reject the connection with a close code', async () => {
        const app = bootNodeApp([EchoController], { properties: { 'server.port': 0 } });
        const server = await startNodeServer(app);

        try {
            const socket = await SocketTestClient.connect(`ws://${server.origin}/ws/reject`);
            const info = await socket.closed;
            expect(info.code).toBe(1008);
            expect(info.reason).toBe('unauthenticated');
        } finally {
            await server.close();
            app.close();
        }
    });

    test('header overrides ride the handshake too', async () => {
        const app = bootNodeApp([EchoController], { properties: { 'server.port': 0 } });
        const server = await startNodeServer(app);

        try {
            // An explicit Cookie header wins over the jar-style cookies option.
            const socket = await SocketTestClient.connect(`ws://${server.origin}/ws/echo`, {
                headers: { cookie: 'session=from-header' },
                cookies: { session: 'ignored' },
            });
            expect(await socket.nextMessage()).toBe('session:from-header');
            socket.close();
            await socket.closed;
        } finally {
            await server.close();
            app.close();
        }
    });
});
