/**
 * Conditional-GET JSON producer view.
 */
import { MediaTypes } from '@ndigo/core';
import type { ResponseHeaders } from '@ndigo/http';
import type { Route } from '@ndigo/router';
import { conditionalGet, deriveETag } from './conditional-get.js';
import type { ProducerView, RenderResult } from './producer-view.js';

/**
 * Cache policy for {@link ConditionalJSONView}.
 */
export interface ConditionalJSONViewOptions {
    /**
     * `Cache-Control` value sent on both the `200` and the `304`. Choose the
     * policy explicitly: `public, max-age=0, must-revalidate` for public data,
     * `private, max-age=0, must-revalidate` for authenticated data, and never
     * `no-store` if validator reuse is intended.
     */
    readonly cacheControl: string;
    /**
     * Optional `Vary` value when the representation depends on request
     * headers or cookies (for example `Cookie` on an authenticated route).
     */
    readonly vary?: string;
    /**
     * Optional principal or tenant scope mixed into the ETag derivation.
     * Different scopes yield different entity tags even for byte-identical
     * bodies, so a validator issued to one principal can never revalidate
     * another principal's response. Use a stable id (for example
     * `principal.id`), never a display name.
     */
    readonly scope?: string;
    /**
     * Exact `Content-Type` for the non-304 response when an endpoint's
     * contract spells it differently from `application/json` (for example
     * `application/json; charset=utf-8`). It is never attached to a `304`.
     */
    readonly contentType?: string;
}

/**
 * A `ProducerView` that serializes its model as JSON and applies conditional-GET
 * semantics (strong ETag, `If-None-Match` comparison, bodyless `304`).
 *
 * The JSON body is `JSON.stringify(model ?? null)`. Unscoped ETags are derived
 * from that body; `scope` includes the scope in the hash so validators cannot
 * cross principals. `Cache-Control` and `Vary` are preserved on both `200` and
 * `304`; an exact `contentType` is applied to the `200` only.
 *
 * Return it through a `ModelAndView` from a handler:
 * `new ModelAndView(new ConditionalJSONView(options), model)`. The Node
 * dispatcher supplies the route, including request headers, so the handler
 * needs no route parameter.
 *
 * @example
 * ```ts
 * import { ConditionalJSONView } from '@ndigo/view';
 * import { PathRoute } from '@ndigo/router';
 *
 * const view = new ConditionalJSONView({
 *     cacheControl: 'public, max-age=0, must-revalidate',
 * });
 * const result = await view.renderTo({ items: [] }, new PathRoute('/items'));
 * console.log(result.status); // 200
 * console.log(result.headers?.['Cache-Control']); // 'public, max-age=0, must-revalidate'
 * ```
 */
export class ConditionalJSONView implements ProducerView {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "ConditionalJSONView".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object ConditionalJSONView]"
     */
    get [Symbol.toStringTag](): string {
        return 'ConditionalJSONView';
    }

    readonly #options: ConditionalJSONViewOptions;

    /**
     * Creates a conditional JSON view.
     *
     * @param options - Cache policy, optional `Vary`, scope, and exact
     *   `Content-Type`.
     */
    constructor(options: ConditionalJSONViewOptions) {
        this.#options = options;
    }

    /**
     * Produces the JSON response document with conditional-GET handling.
     *
     * @param model - The JSON model to serialize (the same value a plain
     *   handler return would have serialized).
     * @param route - The current route, carrying request headers and method.
     * @returns A `200` document with `ETag` and cache headers, or a bodyless
     *   `304` when the request's `If-None-Match` matches the current tag.
     */
    async renderTo(model: unknown, route: Route): Promise<RenderResult> {
        const body = JSON.stringify(model ?? null);
        const headers: ResponseHeaders = { 'Cache-Control': this.#options.cacheControl };
        if (this.#options.vary !== undefined) {
            headers['Vary'] = this.#options.vary;
        }
        const etag =
            this.#options.scope === undefined
                ? undefined
                : await deriveETag(JSON.stringify([this.#options.scope, body]));
        return conditionalGet(
            route,
            {
                mediaType: MediaTypes.APPLICATION_JSON,
                headers,
                body,
            },
            {
                ...(etag === undefined ? {} : { etag }),
                ...(this.#options.contentType === undefined
                    ? {}
                    : { representationHeaders: { 'Content-Type': this.#options.contentType } }),
            }
        );
    }
}
