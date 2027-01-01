/**
 * Conditional-GET helpers for dynamic views.
 */
import { IllegalStateError } from '@ndigo/core';
import { ETAG, HTTPHeaders, IF_NONE_MATCH, type ResponseHeaders } from '@ndigo/http';
import { getRequestHeader, type Route } from '@ndigo/router';
import type { RenderResult } from './producer-view.js';

/**
 * Options for {@link conditionalGet}.
 */
export interface ConditionalGetOptions {
    /**
     * Entity tag for the representation. Required when the body is a stream
     * (`AsyncIterable`); otherwise omitted to derive a strong ETag from a
     * string or byte body.
     */
    etag?: string;
    /**
     * Representation headers (for example an exact
     * `Content-Type: application/atom+xml; charset=utf-8`) applied to the
     * non-304 response only, so they never leak onto a `304`. Validator and
     * cache headers (`Cache-Control`, `Vary`, `ETag`) belong in
     * `result.headers`, which are preserved on both `200` and `304`.
     */
    representationHeaders?: ResponseHeaders;
}

const ENTITY_TAG_QUOTE = '"';

/** Strips the RFC 9110 weak prefix `W/` from an entity tag. */
const opaqueTag = (tag: string): string => {
    const trimmed = tag.trim();
    return trimmed.startsWith('W/') ? trimmed.slice(2) : trimmed;
};

/**
 * Splits an `If-None-Match` header into entity tags, respecting quoted
 * opaque-tags (an ETag may contain a comma inside its quotes).
 */
const splitEntityTags = (value: string): string[] => {
    const tags: string[] = [];
    let current = '';
    let quoted = false;

    for (const char of value) {
        if (char === ENTITY_TAG_QUOTE) {
            quoted = !quoted;
        }
        if (char === ',' && !quoted) {
            const tag = current.trim();
            if (tag.length > 0) {
                tags.push(tag);
            }
            current = '';
            continue;
        }
        current += char;
    }

    const tail = current.trim();
    if (tail.length > 0) {
        tags.push(tail);
    }
    return tags;
};

/**
 * Derives a strong entity tag from a complete string or byte body using
 * SHA-256 (Web Crypto — available on Node and in browsers).
 *
 * @param body - The complete response body.
 * @returns A quoted strong entity tag, for example `"<hex digest>"`.
 *
 * @example
 * ```ts
 * const etag = await deriveETag('<feed>...</feed>');
 * ```
 */
export async function deriveETag(body: string | Uint8Array): Promise<string> {
    // Copy byte views so a subarray's offset/length are honored and Web Crypto
    // receives a standalone buffer.
    const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : new Uint8Array(body);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
    return `"${hex}"`;
}

/**
 * Tests whether an `If-None-Match` header matches an entity tag using the
 * RFC 9110 weak comparison (the `W/` prefix is ignored on both sides).
 * Handles comma-separated lists, multiple header lines (a `string[]` is
 * joined first), and the `*` wildcard. Unlike a naive `split(',')`, the
 * splitter honors quoted opaque-tags, so an entity tag containing a comma
 * (`"a,b"`) is treated as one tag rather than two.
 *
 * Migration note for custom validators: earlier helpers sometimes accepted
 * `string[]` and split on commas directly. This function accepts either the
 * raw header string or an array of header lines; callers passing an array no
 * longer need to join it themselves.
 *
 * @param ifNoneMatch - The raw `If-None-Match` header value, header lines as
 *   an array, or `null`/`undefined` when absent.
 * @param etag - The current representation's entity tag (quoted).
 * @returns `true` when a tag in the header matches, or the header is `*`.
 *
 * @example
 * ```ts
 * ifNoneMatchMatches('"old", W/"current"', '"current"'); // true
 * ifNoneMatchMatches(['"old"', 'W/"current"'], '"current"'); // true
 * ifNoneMatchMatches('"a,b", "current"', '"a,b"'); // true — quoted comma
 * ```
 */
export function ifNoneMatchMatches(ifNoneMatch: string | readonly string[] | null | undefined, etag: string): boolean {
    if (!etag) {
        return false;
    }
    const header = typeof ifNoneMatch === 'string' ? ifNoneMatch : (ifNoneMatch ?? []).join(', ');
    if (!header) {
        return false;
    }
    const current = opaqueTag(etag);
    for (const tag of splitEntityTags(header)) {
        if (tag === '*' || opaqueTag(tag) === current) {
            return true;
        }
    }
    return false;
}

/**
 * Applies conditional-GET semantics to a view's render result.
 *
 * The helper derives a strong ETag from a complete string or `Uint8Array`
 * body (or uses `options.etag` / an existing `ETag` header), exposes it on the
 * result, and compares it against the route's `If-None-Match` header with
 * weak comparison. A matching `GET`/`HEAD` request for a `200` result becomes
 * a `304` with the response headers preserved (minus `Content-Length`) and an
 * empty body. Non-matching requests, and non-GET/HEAD or non-200 results, get
 * the ETag header, a normalized `status` (`200` when omitted), and their
 * normal body. Streamed bodies need an explicit `etag` because the helper
 * does not buffer them.
 *
 * `result.headers` are preserved on both the `200` and `304` responses, so
 * they hold validator/cache metadata (`Cache-Control`, `Vary`, `ETag`,
 * `Expires`). Headers that describe the response body — notably an exact
 * `Content-Type` — go in `options.representationHeaders` and are applied only
 * to the non-304 response. That also avoids `MediaType.toString()`'s
 * compact parameter spelling (`application/atom+xml;charset=utf-8`) when a
 * contract requires a spaced exact header.
 *
 * @param route - The current route (supplies `If-None-Match` and the method).
 * @param result - The render result produced by the view.
 * @param options - Conditional-GET options (explicit entity tag and
 *   non-304 representation headers).
 * @returns The render result (with `status` normalized to `200` when omitted),
 *   or a `304` result when the validator matches.
 * @throws When the body is streamed and no explicit entity tag is supplied.
 *
 * @example
 * ```ts
 * import { MediaTypes } from '@ndigo/core';
 * import type { Route } from '@ndigo/router';
 * import { conditionalGet, type ProducerView, type RenderResult } from '@ndigo/view';
 *
 * declare function renderFeed(model: unknown): string;
 *
 * class AtomFeedView implements ProducerView {
 *     async renderTo(model: unknown, route: Route): Promise<RenderResult> {
 *         return conditionalGet(
 *             route,
 *             {
 *                 mediaType: MediaTypes.APPLICATION_ATOM_XML.withCharset('utf-8'),
 *                 headers: { 'Cache-Control': 'no-cache' },
 *                 body: renderFeed(model),
 *             },
 *             {
 *                 representationHeaders: { 'Content-Type': 'application/atom+xml; charset=utf-8' },
 *             }
 *         );
 *     }
 * }
 * ```
 */
export async function conditionalGet(
    route: Route,
    result: RenderResult,
    options: ConditionalGetOptions = {}
): Promise<RenderResult> {
    const existing = result.headers ? ETAG.get(result.headers) : null;
    let etag = options.etag ?? existing;
    if (!etag) {
        if (typeof result.body === 'string' || result.body instanceof Uint8Array) {
            etag = await deriveETag(result.body);
        } else {
            throw new IllegalStateError('conditionalGet requires an explicit etag for a streamed body');
        }
    }

    const headers = { ...result.headers };
    for (const name of Object.keys(headers)) {
        if (name.toLowerCase() === ETAG.name.toLowerCase()) {
            delete headers[name];
        }
    }
    ETAG.set(headers, etag);

    const method = route.method ?? 'GET';
    const status = result.status ?? 200;
    if (
        (method === 'GET' || method === 'HEAD') &&
        status === 200 &&
        ifNoneMatchMatches(getRequestHeader(route, IF_NONE_MATCH.name), etag)
    ) {
        if (typeof result.body !== 'string' && !(result.body instanceof Uint8Array)) {
            const iterator = result.body[Symbol.asyncIterator]();
            if (typeof iterator.return === 'function') {
                try {
                    await iterator.return();
                } catch {
                    // Closing a discarded stream must not fail the 304 response.
                }
            }
        }
        HTTPHeaders.CONTENT_LENGTH.delete(headers);
        return { status: 304, headers, body: '' };
    }

    let responseHeaders = headers;
    if (options.representationHeaders !== undefined) {
        responseHeaders = { ...headers, ...options.representationHeaders };
        for (const name of Object.keys(responseHeaders)) {
            if (name !== ETAG.name && name.toLowerCase() === ETAG.name.toLowerCase()) {
                delete responseHeaders[name];
            }
        }
        ETAG.set(responseHeaders, etag);
    }
    return { ...result, status, headers: responseHeaders };
}
