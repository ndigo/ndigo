/**
 * View that renders a `ResponseEntity` to a response document.
 */
import { Route } from '@ndigo/router';
import { MediaTypes } from '@ndigo/core';
import { HTTPHeaders, type ResponseHeaders } from '@ndigo/http';
import { type ProducerView, type RenderResult } from '@ndigo/view';
import { ResponseEntity } from './response-entity';
import { isProblemDetails, toProblemDetails, type ProblemDetails } from './problem-details';

/**
 * A view that produces a `ResponseEntity` (status, headers, body) as a
 * complete response document.
 *
 * @example
 * ```ts
 * import { ResponseEntity, ResponseEntityView } from '@ndigo/platform-node';
 * import { PathRoute } from '@ndigo/router';
 *
 * const view = new ResponseEntityView();
 * const result = await view.renderTo(ResponseEntity.ok({ status: 'ok' }), new PathRoute('/health'));
 *
 * console.log(result.status); // 200
 * console.log(result.body); // '{"status":"ok"}'
 * ```
 */
export class ResponseEntityView implements ProducerView {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "ResponseEntityView".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object ResponseEntityView]"
     */
    get [Symbol.toStringTag](): string {
        return 'ResponseEntityView';
    }

    /**
     * Produces the response document (problem+json for 4xx/5xx).
     *
     * @param entity - The response entity.
     * @param route - The current route.
     * @returns The render result.
     */
    async renderTo(entity: ResponseEntity<unknown>, route: Route): Promise<RenderResult> {
        // Every 4xx/5xx response is a problem+json document.
        if (entity.status.code >= 400) {
            const details = isProblemDetails(entity.body)
                ? // The source type is wider than this consumer's contract; the assertion is confined to this boundary.
                  (entity.body as unknown as ProblemDetails)
                : toProblemDetails(entity.body, entity.status.code, entity.status.text, route.path);
            return {
                status: entity.status.code,
                headers: {
                    'Content-Type': 'application/problem+json',
                    // Error responses are not cacheable and negotiation may
                    // select a different content type — the same headers
                    // writeProblem sets, so both problem paths agree.
                    [HTTPHeaders.CACHE_CONTROL.name]: 'no-store',
                    [HTTPHeaders.VARY.name]: 'Accept',
                    ...entity.headers,
                },
                body: JSON.stringify(details),
            };
        }

        const headers: ResponseHeaders = {
            'Content-Type': String(MediaTypes.APPLICATION_JSON),
            ...entity.headers,
        };

        if (entity.body === undefined || entity.body === null) {
            return { status: entity.status.code, headers, body: '' };
        }
        const contentType = headers['Content-Type'];
        const contentTypeText = Array.isArray(contentType) ? contentType.join(',') : (contentType ?? '');
        if (typeof entity.body === 'string' && !contentTypeText.includes('application/json')) {
            // Raw string body for non-JSON content types (e.g. HTML, CSS).
            return { status: entity.status.code, headers, body: entity.body };
        }
        if (Buffer.isBuffer(entity.body)) {
            // Raw binary body (e.g. static file bytes) — never JSON-encode.
            return { status: entity.status.code, headers, body: entity.body };
        }
        return { status: entity.status.code, headers, body: JSON.stringify(entity.body) };
    }
}
