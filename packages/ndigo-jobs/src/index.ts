/**
 * Public API of `@ndigo/jobs` — durable job queues, worker execution, and the
 * transactional outbox for Node.js.
 *
 * @example
 * ```ts
 * import { InProcessJobDriver, JobHandlerRegistry, JobQueue, JobRunner } from '@ndigo/jobs';
 *
 * const driver = new InProcessJobDriver();
 * const queue = new JobQueue({ driver });
 * const registry = new JobHandlerRegistry();
 * const delivered: unknown[] = [];
 * registry.register('email.send', async (payload) => {
 *     delivered.push(payload);
 * });
 *
 * await queue.enqueue({ type: 'email.send', payload: { to: 'ada@example.com' } });
 * const runner = new JobRunner({ driver, registry });
 *
 * console.log(await runner.tick()); // 1
 * await runner.drain();
 * console.log(delivered); // [{ to: 'ada@example.com' }]
 * ```
 */

export type { ClaimOptions, JobId, JobRecord, JobRequest, ResolvedJobRequest } from './job';
export { likeJobDriver, type JobDriver } from './job-driver';
export { DEFAULT_MAX_ATTEMPTS, parseJobPayload, resolveJobRequest, serializeJobPayload } from './request';
export { InProcessJobDriver, type InProcessJobDriverInit } from './in-process-job-driver';
export { JobQueue, type JobQueueInit } from './job-queue';
export {
    JOB_HANDLER_METADATA_PREFIX,
    getJobHandlerMetadata,
    jobHandler,
    type JobHandler,
    type JobHandlerContext,
    type JobHandlerMetadata,
    type JobHandlerOptions,
} from './job-handler';
export { JobHandlerRegistry, likeJobHandlerRegistry, type RegisteredJobHandler } from './job-handler-registry';
export { JobRunner, type JobRunnerInit, type JobRunnerDiagnostics } from './job-runner';
export { startJobSpan, type JobSpan } from './telemetry';
export {
    JobOutboxPublisher,
    likeOutboxStore,
    type OutboxAppendInput,
    type OutboxClaimOptions,
    type OutboxEntry,
    type OutboxPublisher,
    type OutboxStore,
} from './outbox';
export { InProcessOutboxStore, type InProcessOutboxStoreInit } from './in-process-outbox-store';
export { OutboxRelay, type OutboxRelayInit } from './outbox-relay';
export { JOB_DRIVER, JOB_HANDLER_REGISTRY, JOB_QUEUE, JOB_RUNNER } from './context-tokens';
