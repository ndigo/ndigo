/**
 * Content-Type specific {@link HTTPHeader} category.
 *
 * The parsing is owned by `@ndigo/core`'s {@link MediaType}: `for()` folds
 * type/subtype and parameter-name case,
 * unquotes quoted parameter values, and interns — so raw header values
 * parse safely and case variants converge on one instance. The module
 * keeps the functional surface the request pipeline and the mock harness
 * share; new code can use the `HTTPHeaders.CONTENT_TYPE` constant's
 * typed methods or `MediaType` directly.
 */
import { MediaType, MediaTypes } from '@ndigo/core';
import { HTTPHeader } from './http-header';

/** The recognized multipart media type (canonical base-type string; single
 * source is `@ndigo/core`'s `MediaTypes.MULTIPART_FORM_DATA`). */
export const MULTIPART_FORM_DATA = String(MediaTypes.MULTIPART_FORM_DATA);

/**
 * Extracts the bare media type from a `Content-Type` header value: the part
 * before the first `;`, trimmed and lower-cased. `null` when the header is
 * absent or blank — callers that need a string fall back to `''`.
 *
 * @param contentType - The raw `Content-Type` header value.
 * @returns The lower-cased media type without parameters, or `null`.
 *
 * @example
 * ```ts
 * contentTypeBase();
 * ```
 */
export function contentTypeBase(contentType: string | undefined | null): string | null {
    if (!contentType) {
        return null;
    }
    return MediaType.for(contentType)?.baseType ?? null;
}

/**
 * Extracts the multipart boundary from a `Content-Type` value, or `null`.
 * The media type must be `multipart/form-data`; the `boundary` parameter
 * name is matched case-insensitively (RFC 2045 §5.1) and quoted values are
 * unquoted by the MediaType parser. A pre-check only — the parser (busboy)
 * remains the authority on boundary syntax and validity.
 *
 * @param contentType - The raw `Content-Type` header value.
 * @returns The boundary value, or `null` when absent or no multipart type.
 *
 * @example
 * ```ts
 * multipartBoundary();
 * ```
 */
export function multipartBoundary(contentType: string | undefined | null): string | null {
    const mediaType = MediaType.for(contentType ?? '');
    if (mediaType === null || mediaType.baseType !== MULTIPART_FORM_DATA) {
        return null;
    }
    const boundary = mediaType.parameters['boundary'];
    return typeof boundary === 'string' && boundary !== '' ? boundary : null;
}

/**
 * Content-Type header category: value parsing on the constant itself.
 *
 * @example
 * ```ts
 * import { ContentTypeHeader } from '@ndigo/http';
 *
 * const header = new ContentTypeHeader('Content-Type');
 *
 * console.log(header.baseValue('multipart/form-data; boundary=abc')); // 'multipart/form-data'
 * console.log(header.boundary('multipart/form-data; BOUNDARY="x"')); // 'x'
 * console.log(header.boundary('application/json')); // null
 * ```
 */
export class ContentTypeHeader extends HTTPHeader {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "ContentTypeHeader".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object ContentTypeHeader]"
     */
    get [Symbol.toStringTag](): string {
        return 'ContentTypeHeader';
    }

    /**
     * The bare media type of a `Content-Type` value (see
     * {@link contentTypeBase}).
     *
     * @param contentType - The content-type header value.
     * @returns The bare media type, or `null`.
     */
    baseValue(contentType: string | undefined | null): string | null {
        return contentTypeBase(contentType);
    }

    /**
     * The multipart boundary of a `Content-Type` value (see
     * {@link multipartBoundary}).
     *
     * @param contentType - The content-type header value.
     * @returns The boundary, or `null`.
     */
    boundary(contentType: string | undefined | null): string | null {
        return multipartBoundary(contentType);
    }
}
