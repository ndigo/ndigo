/**
 *
 * Job-handler enumeration for the inspect manifest — reads a job-handler
 * registry's `handlers` read model (or any structural equivalent) into sorted
 * {@link InspectJob} rows. The handler function itself is never carried, and
 * `@ndigo/inspect` takes no dependency on the jobs package: the source is
 * structural.
 */

import { compareBy, stringComparator } from '@ndigo/core';
import type { InspectJob, InspectJobSource } from './types';

/**
 * Enumerate the registered job handlers from a job source.
 *
 * Rows are sorted by job type so the manifest is deterministic regardless of
 * registration order. `undefined` means "no jobs" (the optional input) and
 * yields `[]`.
 *
 * @param source - The job-handler source, or `undefined` for no jobs.
 * @returns The sorted job rows.
 *
 * @example
 * ```ts
 * const rows = collectJobs({ handlers: registry.handlers });
 * console.log(rows.map((job) => job.type));
 * ```
 */
export function collectJobs(source: InspectJobSource | undefined): InspectJob[] {
    if (source === undefined) return [];
    return [...source.handlers]
        .map((handler) => {
            const row: InspectJob = { type: handler.type, name: handler.name };
            if (handler.maxAttempts !== undefined) row.maxAttempts = handler.maxAttempts;
            if (handler.timeoutMs !== undefined) row.timeoutMs = handler.timeoutMs;
            return row;
        })
        .sort(compareBy((job) => job.type, stringComparator.compare));
}
