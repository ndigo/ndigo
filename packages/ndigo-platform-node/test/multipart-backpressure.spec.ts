/**
 */
// @vitest-environment node
import { describe, test, expect } from 'vitest';
import { PassThrough, EventEmitter } from 'node:stream';
import type { WriteStream } from 'node:fs';
import { collectFile } from '../src/_multipart-file-collector';
import { NodeMultipartContext } from '../src/multipart-file';
import type { ResolvedMultipartLimits } from '../src/_multipart-limits';

/**
 * Backpressure regression (PERF-02): the spill-to-disk path must pause the
 * part stream while the temp-file write buffer is saturated instead of
 * queueing the entire upload in memory. The collector's spill-stream seam is
 * injected so the test drives `write()` return values and `drain` explicitly.
 */

const LIMITS: ResolvedMultipartLimits = {
    maxFileSize: 1024 * 1024,
    fileThreshold: 1, // spill on the first chunk
    maxRequestSize: 8 * 1024 * 1024,
    maxFiles: 5,
    maxFields: 20,
    maxFieldSize: 1024,
} as unknown as ResolvedMultipartLimits;

interface SlowWritable {
    write: (chunk: Buffer) => boolean;
    end: () => void;
    destroy: () => void;
    readonly destroyed: boolean;
    saturate: () => void;
    drain: () => void;
    readonly writeCount: number;
    emit: (event: string, ...args: unknown[]) => boolean;
}

/** Minimal WriteStream stand-in with controllable backpressure. */
function makeSlowWritable(): SlowWritable & WriteStream {
    let destroyed = false;
    let ended = false;
    let full = false;
    let writeCount = 0;
    const stream = Object.assign(new EventEmitter(), {
        write: (chunk: Buffer): boolean => {
            writeCount += 1;
            if (destroyed || ended) return false;
            return !full;
        },
        end: () => {
            ended = true;
            queueMicrotask(() => stream.emit('finish'));
        },
        destroy: () => {
            destroyed = true;
        },
        // Test controls:
        saturate: () => {
            full = true;
        },
        drain: () => {
            full = false;
            stream.emit('drain');
        },
    });
    // Object.assign would snapshot the getters as plain values — the
    // accessors must be defined on the target to read the live closures.
    Object.defineProperty(stream, 'destroyed', { get: () => destroyed });
    Object.defineProperty(stream, 'writeCount', { get: () => writeCount });
    return stream as unknown as SlowWritable & WriteStream;
}

describe('multipart spill backpressure (PERF-02)', () => {
    test('pauses the part stream while the temp-file write buffer is saturated', async () => {
        const context = new NodeMultipartContext();
        const writable = makeSlowWritable();
        const stream = new PassThrough();

        const pending = collectFile(
            context,
            'file',
            '/tmp',
            stream as never,
            { filename: 'a.bin', mimeType: 'application/octet-stream' },
            LIMITS,
            () => undefined,
            () => undefined,
            () => writable
        );

        const giveControl = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

        // Chunk 1 spills to disk (threshold 1) and lands while writable.
        stream.write(Buffer.from('chunk-1'));
        await giveControl();
        await giveControl();
        expect(writable.writeCount).toBe(1);

        // Saturate before chunk 2: the collector must pause the source
        // instead of writing into the full buffer.
        writable.saturate();
        stream.write(Buffer.from('chunk-2'));
        await giveControl();
        expect(writable.writeCount).toBe(2);
        expect(stream.isPaused()).toBe(true);

        // Draining must resume the source and let the upload complete.
        writable.drain();
        await giveControl();
        expect(stream.isPaused()).toBe(false);

        for (let index = 3; index <= 5; index++) {
            stream.write(Buffer.from(`chunk-${index}`));
        }
        stream.end();
        const result = await pending;
        expect(result.name).toBe('file');
    });

    test('a temp-file write error rejects the part instead of crashing the process', async () => {
        const context = new NodeMultipartContext();
        const writable = makeSlowWritable();
        const stream = new PassThrough();

        const pending = collectFile(
            context,
            'file',
            '/tmp',
            stream as never,
            { filename: 'a.bin', mimeType: 'application/octet-stream' },
            LIMITS,
            () => undefined,
            () => undefined,
            () => writable
        );

        const giveControl = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
        // Two chunks (2 bytes total > threshold 1) trigger the spill and put
        // the collector's error listener in place.
        stream.write(Buffer.from('x'));
        stream.write(Buffer.from('x'));
        await giveControl();
        await giveControl();
        expect(writable.writeCount).toBeGreaterThanOrEqual(2);
        writable.emit('error', new Error('ENOSPC: no space left on device'));

        await expect(pending).rejects.toThrow(/ENOSPC/);
        expect(writable.destroyed).toBe(true);
    });

    test('an over-limit part keeps draining without pausing the source', async () => {
        const context = new NodeMultipartContext();
        const writable = makeSlowWritable();
        let overLimitCalls = 0;
        const stream = new PassThrough();

        const pending = collectFile(
            context,
            'file',
            '/tmp',
            stream as never,
            { filename: 'a.bin', mimeType: 'application/octet-stream' },
            { ...LIMITS, maxFileSize: 1 } as unknown as ResolvedMultipartLimits,
            () => undefined,
            () => {
                overLimitCalls += 1;
            },
            () => writable
        );

        stream.write(Buffer.from('first'));
        await new Promise((resolve) => setImmediate(resolve));
        stream.end();

        await pending;
        expect(overLimitCalls).toBe(1);
        // The over-limit path never wrote to the spill target and never
        // paused the source — the parser needs the stream drained to EOF.
        expect(writable.writeCount).toBe(0);
        expect(stream.isPaused()).toBe(false);
    });
});
