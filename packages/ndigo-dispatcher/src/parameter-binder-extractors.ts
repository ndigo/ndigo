/**
 * Binder parameter extractor factories (whole-source binders and special values).
 */

import { MethodParameterType } from './parameter-types';
import type { DataBindingSource, ParameterExtractor, ParameterExtractorOptions } from './parameter-types';
import { REQUEST_SIGNAL_ATTRIBUTE } from '@ndigo/router';
import { attributeValue } from './parameter-value-extractors';

/**
 * Factory function: Create a whole-source data-binding parameter extractor.
 * Binds an entire flat source (e.g. `body`, `query`) into one nested object
 * via `DataBinder`, optionally filtering by prefix. Dotted client keys
 * (`address.street`) nest; repeated keys bind as arrays.
 *
 * The optional target constructor makes the bound result a real instance of
 * the target instead of a plain object (mirrors `@file()`'s explicit-marker
 * convention).
 *
 * @example
 * ```ts
 * parameters({
 *   user: dataBinderValue('body'),
 *   profile: dataBinderValue('body', ProfileForm, { prefix: 'profile.' })
 * })
 * ```
 *
 * @param source - The data source name.
 * @param target - Optional target constructor for the bound result.
 * @param options - Required/default/prefix/conversion options.
 * @returns The parameter extractor.
 */
export function dataBinderValue(
    source: DataBindingSource,
    target?: new () => object,
    options: {
        required?: boolean;
        defaultValue?: string;
        convertType?: { source: unknown; target: unknown };
        prefix?: string;
    } = {}
): ParameterExtractor {
    return {
        type: MethodParameterType.data(source),
        name: source,
        required: options.required ?? false,
        defaultValue: options.defaultValue ?? null,
        convertType: options.convertType ?? undefined,
        prefix: options.prefix ?? null,
        target,
    };
}

/**
 * Factory function: bind the request-scoped `AbortSignal`.
 *
 * The signal aborts when the client disconnects or the server's shutdown
 * deadline forces in-flight requests closed. Handlers and interceptors use it
 * to stop work — and to derive cancellation for downstream calls. It is
 * `undefined` when the platform did not attach one (hand-built routes).
 *
 * @example
 * ```ts
 * class ReportsController {
 *     @parameters({ signal: requestSignalValue() })
 *     async export(signal: AbortSignal): Promise<void> {
 *         if (signal.aborted) return;
 *     }
 * }
 * ```
 *
 * @returns The parameter extractor.
 */
export function requestSignalValue(): ParameterExtractor {
    return attributeValue(REQUEST_SIGNAL_ATTRIBUTE);
}

/**
 * Factory function: Create a multipart/form-data file-part extractor.
 * The client field name defaults to the method-argument name; pass an explicit
 * name only when the form field differs from the JS variable. Resolved by
 * `NodeMultipartFileMethodArgumentResolver` (ndigo-platform-node).
 *
 * The bound value is a union: one part under the field name is a
 * `MultipartFile`, several parts are a `MultipartFile[]`, and no part at all is
 * the extractor's `defaultValue` — `null`, never `undefined`. Declare the
 * handler parameter as `MultipartFile | MultipartFile[] | null` and narrow
 * before use; an `undefined`-only check misses a missing upload and a later
 * `file.contentType` access throws a 500.
 *
 * A missing part resolves to `null` unless the part is declared required:
 * `fileValue('avatar', { required: true })` makes a missing upload a
 * {@link error.MissingParameterError | MissingParameterError} (HTTP 400)
 * instead of a late TypeError (DOC-5).
 *
 * @example
 * ```ts
 * parameters({
 *   avatar: fileValue(),
 *   profile: fileValue('avatar_url'),
 *   cv: fileValue('cv', { required: true })
 * })
 * ```
 *
 * @param partName - The multipart field name; defaults to the argument name.
 * @param options - Extractor options (`required`).
 * @returns The parameter extractor.
 */
export function fileValue(partName?: string, options: ParameterExtractorOptions = {}): ParameterExtractor {
    return {
        type: MethodParameterType.MULTIPART_FILE,
        name: partName ?? '',
        required: options.required ?? false,
        defaultValue: null,
        partName,
    };
}

/**
 * Factory function: Create a multipart JSON/text-part extractor.
 *
 * Reads a named `multipart/form-data` part and binds it like `@RequestBody`:
 * JSON parts parse to an object (raw-text fallback), optionally into a real
 * target instance, then through the shared conversion + Zod `convert` hook.
 * File parts stay `fileValue()`/`MultipartFile`.
 *
 * The part name follows the `fileValue` convention — explicit when
 * given, otherwise the method-argument name. Mirrors the reference
 * `@RequestPart(value)` with parameter-name fallback:
 *
 * - `requestPart()` reads the part named after the argument as a plain object;
 * - `requestPart(MetaDto)` does the same into an instantiated DTO;
 * - `requestPart('meta', MetaDto)` overrides the part name.
 *
 * Resolved by `NodeRequestPartMethodArgumentResolver` (ndigo-platform-node).
 *
 * A missing part resolves to the extractor's `defaultValue` (`null`) unless
 * the part is declared required: requestPart('meta', undefined, \{ required:
 * true \}) / requestPart(MetaDto, \{ required: true \}) make a missing part
 * a {@link error.MissingParameterError | MissingParameterError} (HTTP 400) instead of a late TypeError
 * (DOC-5).
 *
 * @example
 * ```ts
 * parameters({
 *   meta: requestPart(MetaDto),
 *   biography: requestPart('bio'),
 *   file: fileValue()
 * })
 * ```
 *
 * @param partName - The multipart field name; defaults to the argument name.
 * @param target - Optional target constructor for the bound part.
 * @param options - Extractor options (`required`).
 * @returns The parameter extractor.
 */
export function requestPart(
    partName?: string,
    target?: new () => object,
    options?: ParameterExtractorOptions
): ParameterExtractor;
/**
 * Creates a request-part extractor targeting a DTO.
 *
 * @param target - The DTO constructor.
 * @param options - Extractor options (`required`).
 * @returns The parameter extractor.
 *
 * @example
 * ```ts
 * parameters({ meta: requestPart(MetaDto) })
 * ```
 */
export function requestPart(target: new () => object, options?: ParameterExtractorOptions): ParameterExtractor;
/**
 * Creates a request-part extractor.
 *
 * @param partNameOrTarget - The part name or a DTO constructor.
 * @param targetOrOptions - The DTO constructor or options.
 * @param options - Extractor options (`required`).
 * @returns The parameter extractor.
 *
 * @example
 * ```ts
 * parameters({ meta: requestPart('meta', MetaDto) })
 * ```
 */
export function requestPart(
    partNameOrTarget?: string | (new () => object),
    targetOrOptions?: (new () => object) | ParameterExtractorOptions,
    options: ParameterExtractorOptions = {}
): ParameterExtractor {
    // Normalize the overloads: `(partName[, target][, options])` vs
    // `(target[, options])` — in the target-first form the options arrive in
    // the `targetOrOptions` slot.
    const partName = typeof partNameOrTarget === 'function' ? undefined : partNameOrTarget;
    const target =
        typeof partNameOrTarget === 'function'
            ? partNameOrTarget
            : typeof targetOrOptions === 'function'
              ? targetOrOptions
              : undefined;
    const resolvedOptions = typeof targetOrOptions === 'object' && targetOrOptions !== null ? targetOrOptions : options;
    return {
        type: MethodParameterType.REQUEST_PART,
        name: partName ?? '',
        required: resolvedOptions.required ?? false,
        defaultValue: null,
        partName,
        target,
    };
}

/**
 * Binder for the current `Route` object. Explicit replacement for the
 * removed implicit route-injection.
 *
 * The `*Value(name)` contract extracts a value *named* `name` from its
 * source — so no-argument `routeValue()` binds the whole `Route` (there is
 * no "route" property to extract), and a named call binds a `Route`
 * property: `routeValue('path')`, `routeValue('method')`, `routeValue('id')`
 * (plus framework context stashed in `route.attributes`, matching
 * `attributeValue`). Available on route/request mappings (the dispatch
 * unit); not available on sockets.
 *
 * @example
 * ```ts
 * class RouteController {
 *   @parameters({ route: routeValue() })
 *   async handle(route: Route) {}
 * }
 * ```
 *
 * @param name - The `Route` property to bind; omit to bind the `Route` itself.
 * @returns A route-value extractor.
 */
export function routeValue(name?: string): ParameterExtractor {
    return {
        type: MethodParameterType.ROUTE,
        name: name ?? '',
        required: false,
        defaultValue: null,
    };
}

/**
 * Binder for the `SocketSession` on a socket mapping. Explicit replacement
 * for the removed implicit session injection: the session is only bound
 * where the handler asks for it, like every other value.
 *
 * @param name - The extractor name (defaults to `'session'`).
 * @returns A socket-session extractor.
 *
 * @example
 * ```ts
 * parameters({ session: socketSessionValue() })
 * ```
 */
export function socketSessionValue(name: string = 'session'): ParameterExtractor {
    return {
        type: MethodParameterType.SOCKET_SESSION,
        name,
        required: false,
        defaultValue: null,
    };
}

/**
 * Binder for the entire matched path string — `pathValue()` binds the
 * request/socket path (e.g. `/abc/42`) as a value, distinct from
 * `pathVariable` which extracts a single inferred segment (`:id` → `42`).
 * Available on route, request, and socket mappings.
 *
 * @returns A full-path extractor.
 *
 * @example
 * ```ts
 * parameters({ path: pathValue() })
 * ```
 */
export function pathValue(): ParameterExtractor {
    return {
        type: MethodParameterType.ROUTE,
        name: 'path',
        required: false,
        defaultValue: null,
    };
}

/**
 * Binder for the request's HTTP method (`route.method`) — e.g. to branch at
 * runtime on which verb hit a method-less route mapping. Available on route
 * and request mappings.
 *
 * @returns A method extractor.
 *
 * @example
 * ```ts
 * parameters({ method: methodValue() })
 * ```
 */
export function methodValue(): ParameterExtractor {
    return {
        type: MethodParameterType.ROUTE,
        name: 'method',
        required: false,
        defaultValue: null,
    };
}
