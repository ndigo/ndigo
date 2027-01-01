/**
 * Declarative HTTP cache-policy metadata.
 */

/**
 * The cache policy a route or API operation advertises in metadata.
 *
 * Shared by `@apiDocs({ cachePolicy })`, OpenAPI (`x-ndigo-cachePolicy`), and
 * the inspect manifest so tests and tools can verify validator/cache headers
 * from metadata instead of prose. This is descriptive metadata — the handler
 * or a response view still emits the actual `ETag`/`Cache-Control`/`Vary`
 * headers.
 *
 * @example
 * ```ts
 * const policy: CachePolicy = {
 *     etag: true,
 *     cacheControl: 'private, max-age=0, must-revalidate',
 *     vary: ['Cookie'],
 * };
 * ```
 */
export interface CachePolicy {
    /** Whether responses carry an `ETag` validator and support `If-None-Match` → `304`. */
    readonly etag?: boolean;
    /** The `Cache-Control` header value sent on responses. */
    readonly cacheControl?: string;
    /** The `Vary` header field names (for example `['Cookie']`). */
    readonly vary?: readonly string[];
}
