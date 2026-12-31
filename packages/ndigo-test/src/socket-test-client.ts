/**
 * Socket testing helpers: start the app's real server on an ephemeral port and
 * drive a WebSocket endpoint with a client that carries handshake headers
 * (cookies included).
 */
import { WebSocket } from 'ws';
import type { ClientOptions, RawData } from 'ws';
import { HTTP_SERVER, type HTTPServer } from '@ndigo/platform-node';
import type { NdigoTestApp } from './ndigo-test';

/** Default time to wait for a connection or a message (milliseconds). */
const DEFAULT_TIMEOUT_MS = 5_000;

/**
 * A started test server bound to an ephemeral port.
 *
 * @example
 * ```ts
 * const app = bootNodeApp([EchoConfiguration], { properties: { 'server.port': 0 } });
 * const server = await startNodeServer(app);
 * console.log(server.origin); // '127.0.0.1:54321'
 * ```
 */
export interface TestServer {
    /** `host:port` for building URLs. */
    readonly origin: string;
    /** The kernel-assigned port. */
    readonly port: number;
    /** The managed HTTP server (already running). */
    readonly server: HTTPServer;
    /** Stops the server. */
    close(): Promise<void>;
}

/**
 * Starts the application's managed HTTP server on the port the context
 * configured.
 *
 * Boot the app with `properties: { 'server.port': 0 }` (or `PORT=0`) for an
 * ephemeral port. Socket endpoints need the real server: the upgrade path is
 * where the handshake, cookies, and the session registry come together.
 *
 * @param app - The booted test app.
 * @returns The started server and its origin.
 *
 * @example
 * ```ts
 * const app = bootNodeApp([EchoConfiguration], { properties: { 'server.port': 0 } });
 * const server = await startNodeServer(app);
 * // ... connect, assert ...
 * await server.close();
 * app.close();
 * ```
 */
export async function startNodeServer(app: NdigoTestApp): Promise<TestServer> {
    const server = app.context.getValue(HTTP_SERVER);
    if (!server.isRunning) {
        await server.start();
    }
    const port = server.port;
    return {
        origin: `127.0.0.1:${port}`,
        port,
        server,
        close: () => server.close(),
    };
}

/**
 * Handshake options for {@link SocketTestClient.connect}.
 *
 * @example
 * ```ts
 * const init: SocketTestClientInit = { cookies: { session: 'token-1' } };
 * ```
 */
export interface SocketTestClientInit {
    /** Headers sent with the upgrade request (lower-cased names recommended). */
    headers?: Record<string, string>;
    /** Cookies merged into the `Cookie` header (explicit header entries win). */
    cookies?: Record<string, string>;
    /** Requested WebSocket subprotocols. */
    protocols?: string | string[];
    /** Connection timeout in milliseconds (default 5000). */
    timeoutMs?: number;
}

/**
 * What the peer sent on close.
 *
 * @example
 * ```ts
 * const value = {} as SocketCloseInfo;
 * ```
 */
export interface SocketCloseInfo {
    /** Close status code (1000 normal, 1008 policy, …). */
    code: number;
    /** Close reason, as sent on the wire. */
    reason: string;
    /** Whether the closing handshake completed cleanly. */
    wasClean: boolean;
}

/** Joins cookies into one `Cookie` header value. */
function cookieHeader(cookies: Record<string, string> | undefined): string | undefined {
    const entries = Object.entries(cookies ?? {});
    return entries.length === 0 ? '' : entries.map(([name, value]) => `${name}=${value}`).join('; ');
}

/** Raw frame data as text. */
function toText(data: RawData): string {
    if (typeof data === 'string') {
        return data;
    }
    if (Array.isArray(data)) {
        return Buffer.concat(data).toString('utf-8');
    }
    return data instanceof ArrayBuffer ? new TextDecoder().decode(data) : data.toString('utf-8');
}

/**
 * A WebSocket client for integration tests: connects with headers/cookies,
 * exposes inbound frames as an async iterator, and resolves a close promise.
 *
 * Text frames arrive as strings, binary frames as `Uint8Array`. A handshake
 * that carries `cookies`/`headers` reaches the endpoint exactly like a real
 * client's upgrade request, so session authentication works without a cast or
 * an internal transport seam.
 *
 * @example
 * ```ts
 * import { bootNodeApp, SocketTestClient, startNodeServer } from '@ndigo/test';
 *
 * class EchoConfiguration {}
 * const app = bootNodeApp([EchoConfiguration], { properties: { 'server.port': 0 } });
 * const server = await startNodeServer(app);
 * const socket = await SocketTestClient.connect(`ws://${server.origin}/ws/echo`, {
 *     cookies: { session: 'token-1' },
 * });
 *
 * socket.send('hello');
 * console.log(await socket.nextMessage()); // 'echo:hello'
 * socket.close();
 * console.log((await socket.closed).code); // 1000
 * await server.close();
 * app.close();
 * ```
 */
export class SocketTestClient {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * @returns The string "SocketTestClient".
     */
    get [Symbol.toStringTag](): string {
        return 'SocketTestClient';
    }

    readonly #socket: WebSocket;
    readonly #queue: unknown[] = [];
    readonly #waiters: Array<{
        resolve: (value: unknown) => void;
        reject: (error: Error) => void;
        timer: ReturnType<typeof setTimeout>;
    }> = [];
    readonly #closed: Promise<SocketCloseInfo>;
    #closedInfo: SocketCloseInfo | null = null;

    private constructor(socket: WebSocket, closed: Promise<SocketCloseInfo>) {
        this.#socket = socket;
        this.#closed = closed;
    }

    /**
     * Connects and waits for the handshake to complete.
     *
     * @param url - The WebSocket URL (`ws://host:port/path`).
     * @param init - Headers, cookies, subprotocols, timeout.
     * @returns A connected client.
     * @throws When the connection fails or times out.
     */
    static async connect(url: string, init: SocketTestClientInit = {}): Promise<SocketTestClient> {
        const timeoutMs = init.timeoutMs ?? DEFAULT_TIMEOUT_MS;
        const headers: Record<string, string> = { ...init.headers };
        const cookies = cookieHeader(init.cookies);
        if (cookies && headers['cookie'] === undefined) {
            headers['cookie'] = cookies;
        }

        const options: ClientOptions = { headers };
        const socket = new WebSocket(url, init.protocols, options);

        // ES2022 lib target: no Promise.withResolvers here.
        let resolve!: (info: SocketCloseInfo) => void;
        const closed = new Promise<SocketCloseInfo>((settle) => {
            resolve = settle;
        });
        const client = new SocketTestClient(socket, closed);

        socket.on('message', (data, isBinary) => {
            client.#deliver(isBinary ? new Uint8Array(data as Buffer) : toText(data));
        });
        socket.on('close', (code, reason) => {
            const info: SocketCloseInfo = { code, reason: reason.toString(), wasClean: code !== 1006 };
            client.#closedInfo = info;
            client.#failWaiters(new Error(`Socket closed (${code}${info.reason ? `: ${info.reason}` : ''})`));
            resolve(info);
        });

        await new Promise<void>((resolveOpen, rejectOpen) => {
            const timer = setTimeout(() => {
                socket.terminate();
                rejectOpen(new Error(`Socket did not open within ${timeoutMs}ms: ${url}`));
            }, timeoutMs);
            socket.once('open', () => {
                clearTimeout(timer);
                resolveOpen();
            });
            socket.once('error', (error) => {
                clearTimeout(timer);
                rejectOpen(error instanceof Error ? error : new Error(String(error)));
            });
        });

        return client;
    }

    /**
     * Resolves once the connection closes (by this client or the peer).
     */
    get closed(): Promise<SocketCloseInfo> {
        return this.#closed;
    }

    /**
     * Whether the connection is still open.
     */
    get isOpen(): boolean {
        return this.#socket.readyState === WebSocket.OPEN;
    }

    /**
     * Sends a frame: strings as text, anything else JSON-encoded.
     *
     * @param data - The payload.
     */
    send(data: unknown): void {
        this.#socket.send(typeof data === 'string' ? data : JSON.stringify(data));
    }

    /**
     * Waits for the next inbound frame.
     *
     * @param timeoutMs - How long to wait (default 5000).
     * @returns The frame: a string for text, a `Uint8Array` for binary.
     * @throws When the socket closes or the wait times out.
     */
    nextMessage(timeoutMs: number = DEFAULT_TIMEOUT_MS): Promise<unknown> {
        if (this.#queue.length > 0) {
            return Promise.resolve(this.#queue.shift());
        }
        if (this.#closedInfo !== null) {
            return Promise.reject(new Error(`Socket is closed (${this.#closedInfo.code})`));
        }
        let resolve!: (value: unknown) => void;
        let reject!: (error: Error) => void;
        const promise = new Promise<unknown>((settle, fail) => {
            resolve = settle;
            reject = fail;
        });
        const timer = setTimeout(() => {
            const index = this.#waiters.findIndex((waiter) => waiter.resolve === resolve);
            if (index !== -1) {
                this.#waiters.splice(index, 1);
            }
            reject(new Error(`No socket message within ${timeoutMs}ms`));
        }, timeoutMs);
        this.#waiters.push({ resolve, reject, timer });
        return promise;
    }

    /**
     * Inbound frames as an async iterable; ends when the socket closes or a
     * message wait times out.
     *
     * @param timeoutMs - Per-message wait (default 5000).
     * @returns The message stream.
     */
    async *messages(timeoutMs: number = DEFAULT_TIMEOUT_MS): AsyncGenerator<unknown> {
        for (;;) {
            if (this.#queue.length > 0) {
                yield this.#queue.shift();
                continue;
            }
            if (this.#closedInfo !== null) {
                return;
            }
            try {
                // oxlint-disable-next-line no-await-in-loop -- frames are delivered strictly in order
                yield await this.nextMessage(timeoutMs);
            } catch {
                return;
            }
        }
    }

    /**
     * Starts the closing handshake.
     *
     * @param code - Close status code (default 1000).
     * @param reason - Close reason.
     */
    close(code: number = 1000, reason: string = ''): void {
        this.#socket.close(code, reason);
    }

    /** Stores a frame for the next reader, or hands it to the earliest waiter. */
    #deliver(value: unknown): void {
        const waiter = this.#waiters.shift();
        if (waiter) {
            clearTimeout(waiter.timer);
            waiter.resolve(value);
        } else {
            this.#queue.push(value);
        }
    }

    /** Rejects every pending read after close. */
    #failWaiters(error: Error): void {
        for (const waiter of this.#waiters.splice(0)) {
            clearTimeout(waiter.timer);
            waiter.reject(error);
        }
    }
}
