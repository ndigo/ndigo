/**
 * Public API of `@ndigo/cluster` — the process supervisor for replicated
 * worker slots.
 *
 * @example
 * ```ts
 * import { runCluster } from '@ndigo/cluster';
 *
 * const result = await runCluster({ size: 4, command: ['node', 'dist/main.js'] });
 *
 * console.log(result.exitCode); // 0 after a clean stop
 * console.log(result.slots.length); // 4
 * ```
 */

export {
    ClusterRunner,
    DEFAULT_SHUTDOWN_TIMEOUT_MS,
    runCluster,
    type ClusterChild,
    type ClusterSlotEvent,
    type ClusterRunResult,
    type ClusterRunnerInit,
    type ClusterSignalHost,
    type ClusterSlotSnapshot,
    type ClusterSpawner,
    type ClusterStopReason,
} from './cluster-runner.js';
