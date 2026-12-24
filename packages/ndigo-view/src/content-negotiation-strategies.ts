/**
 * Content-negotiation strategies.
 */
import { MediaType, compareBy, invertComparison, numberComparator } from '@ndigo/core';
import type { ContentNegotiationStrategy } from './content-negotiation-types.js';
import { MappingMediaTypeFileExtensionResolver } from './mapping-media-type-file-extension-resolver.js';

/**
 * Returns the same media types for every request.
 *
 * @example
 * ```ts
 * import { FixedContentNegotiationStrategy } from '@ndigo/view';
 * import { MediaTypes } from '@ndigo/core';
 *
 * const strategy = new FixedContentNegotiationStrategy(MediaTypes.APPLICATION_JSON);
 * const first = strategy.resolveMediaTypes({ path: '/a.json' });
 * const second = strategy.resolveMediaTypes({ path: '/b.html' });
 *
 * console.log(first === second); // true — the same configured array
 * console.log(first.map((mediaType) => mediaType.baseType)); // [ 'application/json' ]
 * ```
 */
export class FixedContentNegotiationStrategy implements ContentNegotiationStrategy {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "FixedContentNegotiationStrategy".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object FixedContentNegotiationStrategy]"
     */
    get [Symbol.toStringTag](): string {
        return 'FixedContentNegotiationStrategy';
    }

    /**
     * The media types this strategy always returns.
     */
    mediaTypes: MediaType[];

    /**
     * Creates a fixed strategy from one or more media types.
     *
     * @param mediaTypes - The media type or types to return.
     */
    constructor(mediaTypes: MediaType | MediaType[]) {
        this.mediaTypes = Array.isArray(mediaTypes) ? mediaTypes : [mediaTypes];
    }

    /**
     * Returns the configured media types.
     *
     * @param request - The current request.
     * @returns The configured media types.
     */
    resolveMediaTypes(request: unknown): MediaType[] {
        return this.mediaTypes;
    }
}

/**
 * Parses an `Accept` header value into ordered media ranges for negotiation.
 *
 * Comma-splits the header and sorts by descending q-value with the header
 * order breaking ties (RFC 9110 §12.4.2 — a stable sort keeps first-listed
 * preference for equal weights). `q=0` ("never") ranges are kept at the end:
 * they are part of what the client asked for (and rejected), so a header that
 * rejects every range still yields one range instead of looking like "no
 * Accept header" — {@link canServeMediaType} never matches them.
 *
 * @param accept - The raw `Accept` header value.
 * @returns The accepted media types in client-preference order.
 */
const parseAcceptedRanges = (accept: string): MediaType[] => {
    const ranges = MediaType.parseAccept(accept);
    return ranges.sort(invertComparison(compareBy((range) => range.qualityFactor, numberComparator.compare)));
};

/**
 * Whether a candidate media type can serve an accepted media range, honoring
 * type/subtype inclusion and wildcard semantics. A range with quality factor
 * `0` ("never") matches nothing. Single source of truth for the
 * candidate-vs-range check shared by the extension strategy and the resolver's
 * final negotiation pass.
 *
 * @param candidate - The media type a view produces.
 * @param accepted - The client-accepted range.
 * @returns `true` when the candidate satisfies the range.
 */
export const canServeMediaType = (candidate: MediaType, accepted: MediaType): boolean =>
    accepted.qualityFactor > 0 &&
    (candidate.includes(accepted) || accepted.includes(candidate) || candidate.matches(accepted));

/**
 * Returns the first candidate media type that can serve one of the accepted
 * ranges, honoring the client's priority order (accepted ranges are already
 * ordered by descending q-value).
 *
 * Single source of truth for the candidate-vs-range walk shared by the
 * extension negotiation strategy and the resolver's final negotiation pass,
 * so both select the same representation for the same `Accept` header.
 *
 * @param candidates - The media types the server can produce, in registration order.
 * @param acceptedRanges - The client-accepted ranges, in client-priority order.
 * @returns The first servable candidate, or `undefined` when none matches.
 *
 * @example
 * ```ts
 * firstServableMediaType();
 * ```
 */
export function firstServableMediaType(candidates: MediaType[], acceptedRanges: MediaType[]): MediaType | undefined {
    for (const accepted of acceptedRanges) {
        for (const candidate of candidates) {
            if (canServeMediaType(candidate, accepted)) {
                return candidate;
            }
        }
    }
    return undefined;
}

/**
 * Base class for content negotiation strategies that also resolve file extensions.
 *
 * @example
 * ```ts
 * import { AbstractMappingContentNegotiationStrategy } from '@ndigo/view';
 * import { MediaTypes } from '@ndigo/core';
 *
 * class AcceptHeaderStrategy extends AbstractMappingContentNegotiationStrategy {
 *     constructor() {
 *         super(new Map([['json', MediaTypes.APPLICATION_JSON], ['html', MediaTypes.TEXT_HTML]]));
 *     }
 * }
 *
 * const strategy = new AcceptHeaderStrategy();
 * const accepted = strategy.resolveMediaTypes({ mediaTypeHint: 'text/html;q=0.5, application/json;q=0.9' });
 *
 * console.log(accepted.map((mediaType) => mediaType.baseType)); // [ 'application/json', 'text/html' ]
 * ```
 */
export abstract class AbstractMappingContentNegotiationStrategy
    extends MappingMediaTypeFileExtensionResolver
    implements ContentNegotiationStrategy
{
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "AbstractMappingContentNegotiationStrategy".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object AbstractMappingContentNegotiationStrategy]"
     */
    get [Symbol.toStringTag](): string {
        return 'AbstractMappingContentNegotiationStrategy';
    }

    /**
     * Resolves the media types for a request.

     * @param request - The current request.
     * @returns Media types from this resolver, optionally filtered by request params.
     */
    resolveMediaTypes(request: unknown): MediaType[] {
        const all = this.getAllMediaTypes();
        const hint = (request as { mediaTypeHint?: string } | undefined)?.mediaTypeHint;
        if (!hint) return all;

        // Parse the FULL Accept header (not merely the first range, stripped
        // at its `;`) into ordered, q-value-prioritized media ranges. The
        // client's preference order, not the server's registration order,
        // drives negotiation; q=0 ranges sort last and never match, so a
        // header that rejects everything still yields the resolver's 406 path.
        return parseAcceptedRanges(hint);
    }

    /**
     * Resolves media types for a specific key within the request.
     *
     * @param request - The current request.
     * @param key - The request key to inspect.
     * @returns The matching media types, or `null` when none are found.
     */
    resolveMediaTypeKey(request: unknown, key: string): MediaType[] | null {
        return null;
    }
}

/**
 * Content negotiation strategy that is intended to derive media types from the request path extension.
 *
 * @example
 * ```ts
 * import { PathExtensionContentNegotiationStrategy } from '@ndigo/view';
 * import { MediaTypes } from '@ndigo/core';
 *
 * const strategy = new PathExtensionContentNegotiationStrategy(
 *     new Map([['json', MediaTypes.APPLICATION_JSON], ['csv', MediaTypes.TEXT_CSV]])
 * );
 * const mediaTypes = strategy.resolveMediaTypes({ path: '/reports/sales.csv' });
 *
 * console.log(mediaTypes.map((mediaType) => String(mediaType))); // [ 'text/csv' ]
 * console.log(strategy.resolveMediaTypes({ path: '/reports/sales' }).length); // 0
 * ```
 */
export class PathExtensionContentNegotiationStrategy
    extends MappingMediaTypeFileExtensionResolver
    implements ContentNegotiationStrategy
{
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "PathExtensionContentNegotiationStrategy".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object PathExtensionContentNegotiationStrategy]"
     */
    get [Symbol.toStringTag](): string {
        return 'PathExtensionContentNegotiationStrategy';
    }

    /**
     * Resolves media types by inspecting the request path extension, falling
     * back to the Accept-header hint when the path has no mapped extension.
     *
     * @param request - The current request.
     * @returns The media type for the file extension, or the parsed Accept
     *   ranges in client-preference order.
     */
    resolveMediaTypes(request: unknown): MediaType[] {
        const req = request as { uri?: string; path?: string; mediaTypeHint?: string } | undefined;
        const uri = req?.uri || req?.path || '';

        if (uri) {
            // Extract the file extension (last segment after the last dot, ignoring query string)
            const pathname = uri.split('?')[0]; // strip query string
            const ext = pathname.match(/\.([^/]+)$/);
            if (ext) {
                const mediaType = this.lookupMediaType(ext[1].toLowerCase());
                if (mediaType) {
                    return [mediaType];
                }
            }
        }

        // No mapped extension: return the parsed Accept ranges (client-
        // preference order) unchanged, exactly like
        // AbstractMappingContentNegotiationStrategy — this class does not
        // extend it (sibling hierarchy). The resolver then compares them with
        // the candidate views and answers 406 when none can serve them.
        // Filtering here against the extension map would hide an accepted-but-
        // unservable range from the resolver and silently serve the first
        // candidate. No hint = no negotiation input ([]).
        const hint = req?.mediaTypeHint;
        if (hint) {
            return parseAcceptedRanges(hint);
        }
        return [];
    }
}
