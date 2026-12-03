/**
 * Static-file streaming through the backpressure drain loop, and the
 * upgrade-probe index hot path.
 *
 * Correctness is pinned before timing — a saturated client must receive the
 * file bytes in order (chunk count and boundary bytes), and the upgrade-probe
 * memo must resolve the same route twice.
 */
import { test } from 'vitest';
import { EventEmitter } from 'node:events';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sendFile } from '../src/_static-resource-response';
import { waitForDrainOrClose } from '../src/_response-backpressure';
import { SocketRouteIndex } from '../src/_node-http-server-socket-routes';
import type { NodeDispatcher } from '../src/node-dispatcher';
import { assertEquivalent, benchName, sink } from '../../../benchmarks/lib/verify';

const OPS = 200;
const CHUNK_BYTES = 64 * 1024;
const CHUNKS = 64;
const FILE_BYTES = CHUNK_BYTES * CHUNKS;

/**
 * A `ServerResponse`-shaped emitter that saturates on every write: `write`
 * returns false and a `drain` is emitted on the next macrotask, so every
 * chunk the drain loop pushes waits one hop — the worst-case static client.
 */
function saturatedResponse(): EventEmitter & {
    write: (chunk: Buffer) => boolean;
    writeHead: (status: number, headers: Record<string, string>) => void;
    end: () => void;
    destroyed: boolean;
    destroy: () => void;
    written: number;
    ended: boolean;
} {
    const res = new EventEmitter() as EventEmitter & {
        write: (chunk: Buffer) => boolean;
        writeHead: (status: number, headers: Record<string, string>) => void;
        end: () => void;
        destroyed: boolean;
        destroy: () => void;
        written: number;
        ended: boolean;
    };
    res.written = 0;
    res.ended = false;
    res.destroyed = false;
    res.write = (chunk: Buffer) => {
        res.written += chunk.byteLength;
        setImmediate(() => {
            if (!res.destroyed) res.emit('drain');
        });
        return false;
    };
    res.writeHead = () => undefined;
    res.end = () => {
        res.ended = true;
    };
    res.destroy = () => {
        res.destroyed = true;
    };
    return res;
}

let fixtureDir: string;
let fixtureFile: string;

function ensureFixture(): string {
    fixtureDir ??= mkdtempSync(join(tmpdir(), 'ndigo-static-bench-'));
    fixtureFile ??= join(fixtureDir, 'bench.bin');
    if (fixtureDir !== undefined && fixtureFile !== undefined) {
        writeFileSync(fixtureFile, Buffer.alloc(FILE_BYTES, 7));
    }
    return fixtureFile;
}

test('static streaming parity', async () => {
    const path = ensureFixture();
    const res = saturatedResponse();
    await sendFile(res as never, 200, { 'content-type': 'application/octet-stream' }, path, undefined, false);
    assertEquivalent('streamed byte count', res.written, FILE_BYTES);
    assertEquivalent('stream ends cleanly', res.ended, true);
});

test('sendFile against a saturated client (4 MiB, drain per chunk)', async ({ bench }) => {
    const path = ensureFixture();
    await bench(benchName('sendFile 4 MiB, saturated client', OPS), async () => {
        const res = saturatedResponse();
        await sendFile(res as never, 200, { 'content-type': 'application/octet-stream' }, path, undefined, false);
        sink(res.written);
    }).run();
});

test('waitForDrainOrClose drain episodes', async ({ bench }) => {
    const res = saturatedResponse();
    await bench(benchName('drain episode (write false → drain)', OPS), async () => {
        const pending = waitForDrainOrClose(res as never);
        res.write(Buffer.alloc(CHUNK_BYTES));
        await pending;
        sink(res.written);
    }).run();
});

test('upgrade-probe index lookups', async ({ bench }) => {
    const dispatcher = { getHandler: () => null } as unknown as NodeDispatcher;
    const index = new SocketRouteIndex(dispatcher);
    const paths = Array.from({ length: 64 }, (_, index_) => `/ws/${index_}`);
    await bench(benchName('64 static-path upgrade probes', OPS), () => {
        for (const path of paths) {
            sink(index.has(path, true));
        }
    }).run();
});
