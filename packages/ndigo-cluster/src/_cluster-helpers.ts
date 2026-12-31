/**
 * Internal seams and state for the cluster supervisor.
 */

import { spawn } from 'node:child_process';
import { isError } from '@ndigo/util';
import { Deque } from '@ndigo/core';
import type { ClusterChild, ClusterSpawner, ClusterSignalHost } from './cluster-types.js';

/**
 * Renders an unknown error for supervision logs without throwing on a
 * malformed value (`null`, a bare string, or an object without `message`).
 */
export function describeError(error: unknown): string {
    if (typeof error === 'string') {
        return error;
    }
    if (isError(error) && typeof error.message === 'string' && error.message.length > 0) {
        return error.message;
    }
    return String(error);
}

/** Shared process-signal host (the runner's default). */
export const PROCESS_SIGNAL_HOST: ClusterSignalHost = {
    on: (signalName, handler) => {
        process.on(signalName, handler);
    },
    removeHandler: (signalName, handler) => {
        process.off(signalName, handler);
    },
};

/**
 * Default spawner — `node:child_process` with inherited stdio (children
 * share the parent console). On POSIX the child is spawned as its own
 * process-group leader (`detached: true`) and `signal`/`kill` target the
 * whole group (`process.kill(-pid, …)`), so a wrapper process such as `tsx`
 * does not leave its Node grandchild orphaned. The runner passes the merged
 * environment (already overlaid with slot variables); it is used as-is.
 */
export const PROCESS_SPAWNER: ClusterSpawner = (options) => {
    const grouped = process.platform !== 'win32';
    const child = spawn(options.command[0] ?? '', options.command.slice(1), {
        cwd: options.cwd,
        env: options.env,
        stdio: 'inherit',
        detached: grouped,
    });
    const signalTree = (signal: NodeJS.Signals): void => {
        const pid = child.pid;
        if (pid === undefined) {
            return;
        }
        if (grouped) {
            try {
                process.kill(-pid, signal);
                return;
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
                    return; // group already gone
                }
            }
        }
        try {
            child.kill(signal);
        } catch {
            // already gone
        }
    };
    let exitPromise: Promise<number> | undefined;
    return {
        pid: child.pid ?? 0,
        signal: signalTree,
        kill: () => signalTree('SIGKILL'),
        waitForExit: () => {
            if (child.exitCode !== null) {
                return Promise.resolve(child.exitCode);
            }
            if (child.signalCode !== null) {
                return Promise.resolve(1);
            }
            if (exitPromise === undefined) {
                exitPromise = new Promise<number>((resolve) => {
                    child.once('exit', (code, signal) => {
                        resolve(code ?? (signal !== null ? 1 : 0));
                    });
                });
            }
            return exitPromise;
        },
    };
};

/**
 * Each slot's supervisor state.
 */
export interface SlotState {
    readonly slot: number;
    child: ClusterChild | null;
    status: 'starting' | 'running' | 'stopping' | 'exited';
    exitCode: number | null;
    restarts: number;
    /** Clock timestamps of this slot's respawns within the current window. */
    restartTimes: Deque<number>;
    /** The supervised lifecycle loop; resolved when the slot settles. */
    readonly loop: Promise<void>;
}
