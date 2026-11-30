/**
 * Staged, rollback-capable file writes for the CLI's installers: stage the
 * planned full content, snapshot anything the package manager may rewrite,
 * commit with per-file temp+rename, and restore everything on failure.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** Lockfiles the supported package managers write; every candidate is probed. */
const LOCKFILE_CANDIDATES = ['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'bun.lock', 'bun.lockb'] as const;

/** Suffix for the temp file a staged write passes through on its way to rename. */
const TEMP_SUFFIX = '.ndigo-tmp';

/**
 * A transaction failure. `step` says where it stopped: `stage` means nothing
 * was written (a staged file changed since the plan), `commit` means the
 * caller must roll back.
 *
 * @example
 * ```ts
 * import { createFileTransaction, TransactionError } from './helpers/transaction.js';
 *
 * const transaction = createFileTransaction('/app');
 * try {
 *     transaction.commit();
 * } catch (error) {
 *     if (error instanceof TransactionError && error.step === 'commit') transaction.rollback();
 *     throw error;
 * }
 * ```
 */
export class TransactionError extends Error {
    /** Where the transaction stopped. */
    readonly step: 'stage' | 'commit';

    /**
     * @param message - What failed and why.
     * @param step - The phase that failed.
     * @param options - The underlying cause, when there is one.
     */
    constructor(message: string, step: 'stage' | 'commit', options?: { cause?: unknown }) {
        super(message, options);
        this.name = 'TransactionError';
        this.step = step;
    }
}

/** One remembered file: its bytes when it existed, or absence. */
interface FileSnapshot {
    readonly path: string;
    readonly existed: boolean;
    readonly bytes: Buffer | null;
}

/**
 * What a file transaction offers its callers.
 *
 * @example
 * ```ts
 * const transaction = createFileTransaction(dir);
 * transaction.snapshotPackageManagerFiles();
 * transaction.stage('src/mcp.ts', content);
 * transaction.commit();
 * ```
 */
export interface FileTransaction {
    /** Snapshots `package.json` and every lockfile the detected manager may rewrite. */
    snapshotPackageManagerFiles(): void;
    /**
     * Queues a full-content write; the target is snapshotted and parents tracked.
     *
     * @param path - Application-relative target file.
     * @param content - The planned full content.
     */
    stage(path: string, content: string): void;
    /**
     * Queues a rendered JSON document. With a base hash the write refuses to
     * overwrite a file that changed since the plan was produced.
     *
     * @param path - Application-relative target file.
     * @param document - The planned document (rendered with two-space indent).
     * @param baseSha256 - The hash the plan was derived from; absent on create.
     */
    stageJson(path: string, document: unknown, baseSha256?: string): void;
    /** Writes every staged file through a temp file; temp files are removed on failure. */
    commit(): void;
    /** Restores snapshots, removes committed-but-new files, prunes created directories. */
    rollback(): void;
}

/**
 * Creates a file transaction over an application directory.
 *
 * Staged writes carry the planned content, so a commit never re-reads or
 * re-parses; a rollback restores exactly the files the transaction observed.
 *
 * @param dir - The application directory every path is relative to.
 * @returns The transaction.
 *
 * @example
 * ```ts
 * const transaction = createFileTransaction('/app');
 * transaction.snapshotPackageManagerFiles();
 * transaction.stage('src/mcp.ts', content);
 * transaction.commit();
 * ```
 */
export function createFileTransaction(dir: string): FileTransaction {
    const snapshots = new Map<string, FileSnapshot>();
    const staged = new Map<string, string>();
    const createdDirs = new Set<string>();

    const snapshot = (path: string): void => {
        if (snapshots.has(path)) return;
        const absolute = join(dir, path);
        const existed = existsSync(absolute);
        snapshots.set(path, { path, existed, bytes: existed ? readFileSync(absolute) : null });
    };

    /** Records every missing ancestor directory of `path`, deepest last. */
    const trackMissingParents = (path: string): void => {
        let current = dirname(path);
        while (current !== '.' && !existsSync(join(dir, current))) {
            createdDirs.add(current);
            const parent = dirname(current);
            if (parent === current) break;
            current = parent;
        }
    };

    return {
        snapshotPackageManagerFiles() {
            snapshot('package.json');
            for (const lockfile of LOCKFILE_CANDIDATES) {
                if (existsSync(join(dir, lockfile))) snapshot(lockfile);
            }
        },

        stage(path, content) {
            snapshot(path);
            trackMissingParents(path);
            staged.set(path, content);
        },

        stageJson(path, document, baseSha256) {
            snapshot(path);
            if (baseSha256 !== undefined) {
                const absolute = join(dir, path);
                if (!existsSync(absolute)) {
                    throw new TransactionError(`${path} disappeared since the plan was produced — plan again`, 'stage');
                }
                const actual = createHash('sha256').update(readFileSync(absolute)).digest('hex');
                if (actual !== baseSha256) {
                    throw new TransactionError(
                        `${path} changed since the plan was produced — plan again before applying`,
                        'stage'
                    );
                }
            }
            staged.set(path, `${JSON.stringify(document, null, 2)}\n`);
        },

        commit() {
            const tempPaths: string[] = [];
            try {
                for (const [path, content] of staged) {
                    const absolute = join(dir, path);
                    mkdirSync(dirname(absolute), { recursive: true });
                    const temp = `${absolute}${TEMP_SUFFIX}`;
                    writeFileSync(temp, content, 'utf8');
                    tempPaths.push(temp);
                    renameSync(temp, absolute);
                }
            } catch (error) {
                for (const temp of tempPaths) rmSync(temp, { force: true });
                throw new TransactionError(
                    `write failed: ${error instanceof Error ? error.message : String(error)}`,
                    'commit',
                    {
                        cause: error,
                    }
                );
            }
        },

        rollback() {
            for (const file of [...snapshots.values()].reverse()) {
                const absolute = join(dir, file.path);
                if (file.existed && file.bytes !== null) writeFileSync(absolute, file.bytes);
                else rmSync(absolute, { force: true });
            }
            const deepestFirst = [...createdDirs].sort(
                (a, b) => b.split('/').length - a.split('/').length || b.length - a.length
            );
            for (const path of deepestFirst) {
                // A created directory that gained foreign content is left alone.
                try {
                    rmSync(join(dir, path), { force: true });
                } catch {
                    // Not empty — keep it.
                }
            }
            snapshots.clear();
            staged.clear();
            createdDirs.clear();
        },
    };
}
