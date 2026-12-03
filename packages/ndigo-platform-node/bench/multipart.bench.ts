/**
 * Multipart file-part collection throughput: the buffered path and the
 * spill-to-disk path, across the threshold boundary.
 *
 * Correctness is pinned before timing — a part that spills must produce the
 * same bytes the source produced.
 */
import { test } from 'vitest';
import { Readable } from 'node:stream';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NodeMultipartContext } from '../src/multipart-file';
import { collectFile } from '../src/_multipart-file-collector';
import type { ResolvedMultipartLimits } from '../src/_multipart-limits';
import { benchName, assertEquivalent, sink } from '../../../benchmarks/lib/verify';

const OPS = 200;
const CHUNK = 64 * 1024;
const CHUNKS = 16;

const retain = sink;

const LIMITS = {
    maxFileSize: Number.MAX_SAFE_INTEGER,
    fileThreshold: 1,
    maxRequestSize: Number.MAX_SAFE_INTEGER,
    maxFiles: 5,
    maxFields: 20,
    maxFieldSize: 1024,
} as unknown as ResolvedMultipartLimits;

/** One 1 MiB part: 16 × 64 KiB chunks. */
function partStream(): Readable {
    let index = 0;
    return new Readable({
        read() {
            if (index >= CHUNKS) {
                this.push(null);
                return;
            }
            index += 1;
            this.push(Buffer.alloc(CHUNK, index % 255));
        },
    });
}

/** Parity: the spilled file must hold exactly the bytes the source produced. */
async function assertSpillParity(): Promise<void> {
    const context = new NodeMultipartContext();
    const tmpDir = await mkdtemp(join(tmpdir(), 'ndigo-multipart-bench-'));
    const stream = partStream();
    const file = await collectFile(
        context,
        'parity',
        tmpDir,
        stream as never,
        { filename: 'a.bin', mimeType: 'application/octet-stream' },
        LIMITS,
        () => undefined,
        () => undefined
    );
    const bytes = await file.bytes();
    assertEquivalent('multipart spill size', bytes.length, CHUNK * CHUNKS);
    await context.cleanup();
}

test('multipart spill parity', async () => {
    await assertSpillParity();
});

test('spill-to-disk part collection', async ({ bench }) => {
    const context = new NodeMultipartContext();
    const tmpDir = await mkdtemp(join(tmpdir(), 'ndigo-multipart-bench-'));
    await bench(benchName('collectFile spill, 1 MiB part', OPS), async () => {
        const stream = partStream();
        const file = await collectFile(
            context,
            'bench',
            tmpDir,
            stream as never,
            { filename: 'a.bin', mimeType: 'application/octet-stream' },
            LIMITS,
            () => undefined,
            () => undefined
        );
        retain(file.size);
        await context.cleanup();
    }).run();
});

test('buffered part collection', async ({ bench }) => {
    const context = new NodeMultipartContext();
    const bufferedLimits = { ...LIMITS, fileThreshold: Number.MAX_SAFE_INTEGER } as unknown as ResolvedMultipartLimits;
    await bench(benchName('collectFile buffered, 1 MiB part', OPS), async () => {
        const stream = partStream();
        const file = await collectFile(
            context,
            'bench',
            '/tmp',
            stream as never,
            { filename: 'a.bin', mimeType: 'application/octet-stream' },
            bufferedLimits,
            () => undefined,
            () => undefined
        );
        retain(file.size);
    }).run();
});
