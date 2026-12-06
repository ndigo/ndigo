/**
 * Simple name-based parameter extractor factories.
 */

import { MethodParameterType } from './parameter-types';
import type { ParameterExtractor, ParameterExtractorOptions } from './parameter-types';

/**
 * Factory function: Create a query parameter extractor
 *
 * @example
 * ```ts
 * parameters({
 *   page: queryValue('page'),
 *   limit: queryValue('limit', { required: true, defaultValue: '10' })
 * })
 * ```
 *
 * @param name - The query parameter name, or `''` for the whole query.
 * @param options - Required/default/conversion options.
 * @returns The parameter extractor.
 */
export function queryValue(name?: string, options: ParameterExtractorOptions = {}): ParameterExtractor {
    return {
        type: MethodParameterType.QUERY,
        name: name ?? '',
        required: options.required ?? false,
        defaultValue: options.defaultValue ?? null,
        convertType: options.convertType ?? undefined,
    };
}

/**
 * Factory function: Create a path parameter extractor
 *
 * @example
 * ```ts
 * parameters({
 *   userId: pathVariable('userId')
 * })
 * ```
 *
 * @param name - The path-variable name, or `''` for the whole path.
 * @param options - Required/default/conversion options.
 * @returns The parameter extractor.
 */
export function pathVariable(name?: string, options: ParameterExtractorOptions = {}): ParameterExtractor {
    return {
        type: MethodParameterType.PATH,
        name: name ?? '',
        required: options.required ?? false,
        defaultValue: options.defaultValue ?? null,
        convertType: options.convertType ?? undefined,
    };
}

/**
 * Factory function: Create a matrix parameter extractor
 *
 * @example
 * ```ts
 * parameters({
 *   color: matrixValue('color'),
 *   size: matrixValue('size', { required: true })
 * })
 * ```
 *
 * @param name - The matrix-parameter name.
 * @param options - Required/default/conversion options.
 * @returns The parameter extractor.
 */
export function matrixValue(name: string, options: ParameterExtractorOptions = {}): ParameterExtractor {
    return {
        type: MethodParameterType.MATRIX,
        name,
        required: options.required ?? false,
        defaultValue: options.defaultValue ?? null,
        convertType: options.convertType ?? undefined,
    };
}

/**
 * Factory function: Create a cookie parameter extractor
 *
 * @example
 * ```ts
 * parameters({
 *   session: cookieValue('SESSIONID'),
 *   token: cookieValue('AUTH_TOKEN', { required: true })
 * })
 * ```
 *
 * @param name - The cookie name, or `''` for the whole jar.
 * @param options - Required/default/conversion options.
 * @returns The parameter extractor.
 */
export function cookieValue(name?: string, options: ParameterExtractorOptions = {}): ParameterExtractor {
    return {
        type: MethodParameterType.COOKIE,
        name: name ?? '',
        required: options.required ?? false,
        defaultValue: options.defaultValue ?? null,
        convertType: options.convertType ?? undefined,
    };
}

/**
 * Factory function: Create a request-session parameter extractor.
 * Reads `request.session` on the Node platform (nested-capable).
 *
 * @example
 * ```ts
 * parameters({
 *   userId: requestSessionValue('userId'),
 *   token: requestSessionValue('AUTH_TOKEN', { required: true })
 * })
 * ```
 *
 * @param name - The session value path, or `''` for the whole session.
 * @param options - Required/default/conversion options.
 * @returns The parameter extractor.
 */
export function requestSessionValue(name?: string, options: ParameterExtractorOptions = {}): ParameterExtractor {
    return {
        type: MethodParameterType.REQUEST_SESSION,
        name: name ?? '',
        required: options.required ?? false,
        defaultValue: options.defaultValue ?? null,
        convertType: options.convertType ?? undefined,
    };
}

/**
 * Factory function: Create a session-storage parameter extractor.
 * Reads `sessionStorage` on the browser platform (scalar-only).
 *
 * @example
 * ```ts
 * parameters({
 *   theme: sessionStorageValue('theme'),
 * })
 * ```
 *
 * @param name - The storage key, or `''` for the whole jar.
 * @param options - Required/default/conversion options.
 * @returns The parameter extractor.
 */
export function sessionStorageValue(name?: string, options: ParameterExtractorOptions = {}): ParameterExtractor {
    return {
        type: MethodParameterType.SESSION_STORAGE,
        name: name ?? '',
        required: options.required ?? false,
        defaultValue: options.defaultValue ?? null,
        convertType: options.convertType ?? undefined,
    };
}

/**
 * Factory function: Create a local-storage parameter extractor.
 * Reads `localStorage` on the browser platform (scalar-only).
 *
 * @example
 * ```ts
 * parameters({
 *   token: localStorageValue('token'),
 * })
 * ```
 *
 * @param name - The storage key, or `''` for the whole jar.
 * @param options - Required/default/conversion options.
 * @returns The parameter extractor.
 */
export function localStorageValue(name?: string, options: ParameterExtractorOptions = {}): ParameterExtractor {
    return {
        type: MethodParameterType.LOCAL_STORAGE,
        name: name ?? '',
        required: options.required ?? false,
        defaultValue: options.defaultValue ?? null,
        convertType: options.convertType ?? undefined,
    };
}

/**
 * Factory function: Create a history-state parameter extractor.
 * Reads `history.state` on the browser platform (nested-capable).
 *
 * @example
 * ```ts
 * parameters({
 *   token: historyStateValue('token'),
 * })
 * ```
 *
 * @param name - The history-state path, or `''` for the whole state.
 * @param options - Required/default/conversion options.
 * @returns The parameter extractor.
 */
export function historyStateValue(name?: string, options: ParameterExtractorOptions = {}): ParameterExtractor {
    return {
        type: MethodParameterType.HISTORY_STATE,
        name: name ?? '',
        required: options.required ?? false,
        defaultValue: options.defaultValue ?? null,
        convertType: options.convertType ?? undefined,
    };
}

/**
 * Factory function: Create a route attribute parameter extractor.
 *
 * @example
 * ```ts
 * parameters({
 *   user: attributeValue('user')
 * })
 * ```
 *
 * @param name - The route-attribute name.
 * @param options - Required/default/conversion options.
 * @returns The parameter extractor.
 */
export function attributeValue(name?: string, options: ParameterExtractorOptions = {}): ParameterExtractor {
    return {
        type: MethodParameterType.ATTRIBUTE,
        name: name ?? '',
        required: options.required ?? false,
        defaultValue: options.defaultValue ?? null,
        convertType: options.convertType ?? undefined,
    };
}

/**
 * Factory function: Create a request-header parameter extractor.
 *
 * @example
 * ```ts
 * parameters({
 *   contentType: headerValue('content-type'),
 *   authorization: headerValue('authorization', { required: true })
 * })
 * ```
 *
 * @param name - The header name, or `''` for the whole header record.
 * @param options - Required/default/conversion options.
 * @returns The parameter extractor.
 */
export function headerValue(name?: string, options: ParameterExtractorOptions = {}): ParameterExtractor {
    return {
        type: MethodParameterType.HEADER,
        name: name ?? '',
        required: options.required ?? false,
        defaultValue: options.defaultValue ?? null,
        convertType: options.convertType ?? undefined,
    };
}

/**
 * Factory function: Create a request-body parameter extractor.
 * Omit the name to bind the entire parsed body object (`bodyValue()`).
 *
 * @example
 * ```ts
 * parameters({
 *   user: bodyValue('user'),
 *   payload: bodyValue()
 * })
 * ```
 *
 * @param name - The body field name, or `''` for the whole body.
 * @param options - Required/default/conversion options.
 * @returns The parameter extractor.
 */
export function bodyValue(name?: string, options: ParameterExtractorOptions = {}): ParameterExtractor {
    return {
        type: MethodParameterType.BODY,
        name: name ?? '',
        required: options.required ?? false,
        defaultValue: options.defaultValue ?? null,
        convertType: options.convertType ?? undefined,
    };
}
