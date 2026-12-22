/**
 * `server.multipart` configuration properties for the Node HTTP server.
 */
import { configurationProperties } from '@ndigo/boot';
import { z } from 'zod';
import type { MultipartLimits } from './parse-multipart-types.js';

/**
 * Schema for `server.multipart.*` — every key is optional, so an absent
 * section leaves the parser's own defaults in charge. Numbers are bytes (or
 * part counts); coercion lets env-var strings bind like JSON numbers.
 */
const multipartLimitsSchema = z.object({
    maxFileSize: z.coerce.number().nonnegative().optional(),
    maxRequestSize: z.coerce.number().nonnegative().optional(),
    maxFiles: z.coerce.number().int().nonnegative().optional(),
    maxFields: z.coerce.number().int().nonnegative().optional(),
    maxParts: z.coerce.number().int().nonnegative().optional(),
    maxFieldSize: z.coerce.number().nonnegative().optional(),
    fileThreshold: z.coerce.number().nonnegative().optional(),
});

/**
 * Multipart parser limits bound from `server.multipart.*`:
 *
 * | Key                        | Default | Meaning                                       |
 * | :------------------------- | :------ | :-------------------------------------------- |
 * | `server.multipart.maxFileSize`    | 10 MiB  | bytes per file part                   |
 * | `server.multipart.maxRequestSize` | 10 MiB  | combined bytes for the whole request  |
 * | `server.multipart.maxFiles`       | 100     | number of file parts                  |
 * | `server.multipart.maxFields`      | 100     | number of text-field parts            |
 * | `server.multipart.maxParts`       | 200     | file + field parts                    |
 * | `server.multipart.maxFieldSize`   | 1 MiB   | bytes per text field                  |
 * | `server.multipart.fileThreshold`  | 128 KiB | spill-to-disk threshold per part      |
 *
 * The defaults live in the parser; setting a key overrides just that limit.
 * Keys are also listed by `ndigo inspect` when this class is passed to
 * `inspectApplication({ configurationClasses })`.
 *
 * @example
 * ```ts
 * import type { MultipartLimitsConfig } from '@ndigo/platform-node';
 *
 * // config file / env:
 * // server.multipart.maxFileSize: 1048576
 * // server.multipart.maxFiles: 3
 * const config = {} as MultipartLimitsConfig;
 * ```
 */
@configurationProperties('server.multipart', { schema: multipartLimitsSchema })
export class MultipartLimitsConfig {
    /** Maximum size of a single file part, in bytes. */
    maxFileSize?: number;
    /** Maximum combined size of the whole request, in bytes. */
    maxRequestSize?: number;
    /** Maximum number of file parts. */
    maxFiles?: number;
    /** Maximum number of text-field parts. */
    maxFields?: number;
    /** Maximum total number of parts (files + fields). */
    maxParts?: number;
    /** Maximum size of a single text field, in bytes. */
    maxFieldSize?: number;
    /** Parts at or below this many bytes stay in memory; larger ones spill to disk. */
    fileThreshold?: number;
}

/**
 * Projects the bound configuration onto the parser's `MultipartLimits`,
 * dropping unset keys so the parser keeps its own default for each.
 *
 * @param config - The bound multipart configuration.
 * @returns The configured limits, or `undefined` when no key was set.
 *
 * @example
 * ```ts
 * multipartLimitsOf({ maxFiles: 3 }); // { maxFiles: 3 }
 * multipartLimitsOf({}); // undefined
 * ```
 */
export function multipartLimitsOf(config: MultipartLimitsConfig): Partial<MultipartLimits> | undefined {
    const limits: Partial<MultipartLimits> = {};
    if (config.maxFileSize !== undefined) limits.maxFileSize = config.maxFileSize;
    if (config.maxRequestSize !== undefined) limits.maxRequestSize = config.maxRequestSize;
    if (config.maxFiles !== undefined) limits.maxFiles = config.maxFiles;
    if (config.maxFields !== undefined) limits.maxFields = config.maxFields;
    if (config.maxParts !== undefined) limits.maxParts = config.maxParts;
    if (config.maxFieldSize !== undefined) limits.maxFieldSize = config.maxFieldSize;
    if (config.fileThreshold !== undefined) limits.fileThreshold = config.fileThreshold;
    return Object.keys(limits).length === 0 ? undefined : limits;
}
