/**
 * File-part collection for the multipart parser: buffering, spill-to-disk,
 * and abort handling.
 */
import type { Readable } from 'node:stream';
import { createWriteStream } from 'node:fs';
import type { WriteStream } from 'node:fs';
import { join } from 'node:path';
import { randomHex } from '@ndigo/util';
import { ProblemTypes, ResponseStatuses } from '@ndigo/http';
import { RequestLimitError } from './http-request-limits.js';
import { NodeMultipartContext, NodeMultipartFile, type Backing, type MultipartFile } from './multipart-file.js';
import type { ResolvedMultipartLimits } from './_multipart-limits.js';

/**
 * Opens a spill target for an upload part.
 *
 * `wx` (O_CREAT | O_EXCL) refuses an existing path instead of following it, so
 * a pre-planted symlink in the shared temp directory can never redirect the
 * write; `0o600` keeps the uploaded bytes owner-only while the file exists.
 *
 * @param tempPath - The generated temp-file path.
 * @returns The writable spill stream.
 */
export function openSpillStream(tempPath: string): WriteStream {
    return createWriteStream(tempPath, { flags: 'wx', mode: 0o600 });
}

/**
 * Consume one file part, buffering it in memory until it exceeds the spill
 * threshold, then streaming the remainder to a temp file. Resolves with the
 * finished {@link MultipartFile}; the parser discards it if an abort fired.
 *
 * @param context - The multipart context (temp-file tracking).
 * @param name - The part name.
 * @param tmpDir - The directory the spill file is written to.
 * @param stream - The file part stream.
 * @param info - The part's filename and MIME type.
 * @param limits - The resolved multipart limits.
 * @param onData - Byte-accounting callback (request cap).
 * @param onOverLimit - Cap-exceeded callback.
 * @param spills - Test seam: creates the spill target (defaults to
 *   {@link openSpillStream}); injecting a controllable writable lets specs
 *   drive backpressure and write errors deterministically.
 * @returns The finished file part.
 */
export function collectFile(
    context: NodeMultipartContext,
    name: string,
    tmpDir: string,
    stream: Readable & { truncated?: boolean },
    info: { filename: string; mimeType: string },
    limits: ResolvedMultipartLimits,
    onData: () => void,
    onOverLimit: () => void,
    spills: (tempPath: string) => WriteStream = openSpillStream
): Promise<MultipartFile> {
    return new Promise<MultipartFile>((resolve, reject) => {
        let mode: 'buffer' | 'temp' = 'buffer';
        const chunks: Buffer[] = [];
        let size = 0;
        let ws: WriteStream | null = null;
        let tempPath: string | null = null;
        let settled = false;
        let ended = false;

        const done = (backing: Backing): void => {
            if (settled) {
                return;
            }
            settled = true;
            resolve(new NodeMultipartFile(name, info.filename, info.mimeType, backing));
        };
        // A part stream destroyed mid-upload (client abort, parser
        // teardown, overflow) never emits 'end' — release the spill target's
        // file descriptor immediately so it cannot leak.
        const closeSpill = (): void => {
            if (ws) {
                ws.destroy();
                ws = null;
            }
        };

        /**
         * Writes one chunk honoring the target's backpressure: when
         * the OS write buffer saturates, the part stream is paused and
         * resumes on `drain`, so a slow temp filesystem cannot queue the
         * whole upload in memory behind the fd.
         */
        const writeWithBackpressure = (chunk: Buffer): void => {
            const target = ws;
            if (!target) return;
            if (target.write(chunk)) return;
            stream.pause();
            const resume = (): void => {
                // `target` is captured: `ws` can be nulled by `closeSpill`
                // before the drain fires (abort/teardown), and the stale
                // resume must never touch the replaced (or destroyed) stream.
                target.off('drain', resume);
                if (!settled && !ended) stream.resume();
            };
            target.once('drain', resume);
        };

        stream.on('data', (chunk: Buffer) => {
            size += chunk.length;
            onData();
            if (stream.truncated || size > limits.maxFileSize) {
                // Over the per-file cap: abort, keep draining, stop storing.
                onOverLimit();
                return;
            }
            if (mode === 'buffer') {
                chunks.push(chunk);
                // PL-2: a threshold of 0 means "force disk for every part" —
                // `size > 0` spills on the first byte.
                if (size > limits.fileThreshold) {
                    // 16 random bytes: the name is unguessable even on a shared
                    // host, and `openSpillStream` refuses an existing path.
                    tempPath = join(tmpDir, `ndigo-upload-${randomHex(16)}`);
                    context.trackTemp(tempPath);
                    ws = spills(tempPath);
                    // A failing spill target (disk full, temp dir removed)
                    // must reject the part instead of crashing the process
                    // on an unhandled 'error' event.
                    ws.once('error', (error) => {
                        closeSpill();
                        if (!settled) reject(error);
                    });
                    // The spill buffer is capped by `fileThreshold`, so the
                    // initial flush is bounded regardless of disk speed; only
                    // the continued stream needs backpressure below.
                    for (const buffered of chunks) {
                        ws.write(buffered);
                    }
                    chunks.length = 0;
                    mode = 'temp';
                }
            } else {
                writeWithBackpressure(chunk);
            }
        });
        stream.on('end', () => {
            ended = true;
            if (mode === 'buffer') {
                done({ kind: 'buffer', data: Buffer.concat(chunks) });
            } else if (ws) {
                ws.once('finish', () => done({ kind: 'temp', path: tempPath as string, size }));
                ws.end();
            } else {
                done({ kind: 'temp', path: tempPath as string, size });
            }
        });
        stream.on('error', (error) => {
            closeSpill();
            if (!settled) {
                reject(error);
            }
        });
        stream.on('close', () => {
            if (settled || ended) {
                // 'end' already ran — normal completion (the temp file's
                // async 'finish' may still be landing); nothing to abort.
                return;
            }
            // Destroyed before 'end' (abort/teardown): settle the part as an
            // abort so the pending bookkeeping clears; the parser-level
            // cleanup unlinks the temp file.
            closeSpill();
            reject(
                new RequestLimitError(
                    ResponseStatuses.BAD_REQUEST,
                    ProblemTypes.requestAborted,
                    'Request aborted before completion'
                )
            );
        });
    });
}
