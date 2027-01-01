/**
 * Process-tree teardown shared by the `ndigo verify` probes: app scripts run
 * as process-group leaders so timeout/cleanup reaches wrapper descendants too.
 */
import type { ChildProcess } from 'node:child_process';

/**
 * Waits for the direct child to exit, resolving `false` on timeout.
 *
 * @param child - The spawned process.
 * @param timeoutMs - How long to wait.
 * @returns Whether the child exited in time.
 */
function waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
    if (child.exitCode !== null || child.signalCode !== null) {
        return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve) => {
        let timer: NodeJS.Timeout;
        const onExit = (): void => {
            clearTimeout(timer);
            resolve(true);
        };
        timer = setTimeout(() => {
            child.off('exit', onExit);
            resolve(false);
        }, timeoutMs);
        timer.unref();
        child.once('exit', onExit);
    });
}

/**
 * Stops the probe server and its whole descendant process tree, waiting for
 * the direct child before returning. On POSIX the server was spawned as a
 * process-group leader (`detached: true`); `process.kill(-pid, signal)`
 * reaches wrapper descendants too. Any survivor that ignored SIGTERM is
 * SIGKILLed with the group even after the direct child exits.
 *
 * @param child - The spawned probe server.
 */
export async function stopProcessTree(child: ChildProcess): Promise<void> {
    const pid = child.pid;
    if (pid === undefined) {
        return;
    }
    const grouped = process.platform !== 'win32';
    const signalTree = (signal: NodeJS.Signals): void => {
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

    if (child.exitCode !== null || child.signalCode !== null) {
        if (grouped) {
            signalTree('SIGKILL');
        }
        return;
    }
    signalTree('SIGTERM');
    if (!(await waitForExit(child, 1_000))) {
        signalTree('SIGKILL');
        await waitForExit(child, 1_000);
        return;
    }
    // Direct child gone; force-kill any wrapper grandchild still in the group.
    if (grouped) {
        signalTree('SIGKILL');
    }
}
