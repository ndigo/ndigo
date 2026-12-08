/**
 * Serializes the `data` request option.
 */
import { is, isString } from '@ndigo/util/types';
import QueryString from '../query-string';
import { HTTPInit, HTTPMethod, InitializationAwareHTTPInterceptor } from '../http';
import { likeIterable, entriesIterator } from '@ndigo/core';

/**
 * Body value accepted by {@link DataParameterHTTPInterceptor}.
 *
 * @example
 * ```ts
 * type _Alias = DataInit;
 * ```
 */
export type DataInit = BodyInit; // | JSONObject;
/**
 * Request settings for {@link DataParameterHTTPInterceptor}.
 *
 * @example
 * ```ts
 * type _Alias = DataParameterInit;
 * ```
 */
export type DataParameterInit = HTTPInit & { data?: DataInit };

/**
 * * set a consistent Content-Type header, and/or read an existing Content-Type header
 * * to affect processing.
 */

const getEntries = (data: DataInit) => entriesIterator(isString(data) ? QueryString.parse(data) : data),
    getOrHead = /^(GET|HEAD)$/i,
    isBodyless = (method: HTTPMethod): boolean => getOrHead.test(method),
    isArrayBuffer = is(ArrayBuffer),
    isDataView = is(DataView),
    isFloat32Array = is(Float32Array),
    isFloat64Array = is(Float64Array),
    isInt8Array = is(Int8Array),
    isInt16Array = is(Int16Array),
    isInt32Array = is(Int32Array),
    isUint8Array = is(Uint8Array),
    isUint8ClampedArray = is(Uint8ClampedArray),
    isUint16Array = is(Uint16Array),
    isUint32Array = is(Uint32Array),
    isTypedArray = (value: unknown): boolean =>
        isFloat32Array(value) ||
        isFloat64Array(value) ||
        isInt8Array(value) ||
        isInt16Array(value) ||
        isInt32Array(value) ||
        isUint8Array(value) ||
        isUint8ClampedArray(value) ||
        isUint16Array(value) ||
        isUint32Array(value),
    isArrayBufferView = (value: unknown): boolean => isTypedArray(value) || isDataView(value),
    isBufferSource = (value: unknown): boolean => isArrayBuffer(value) || isArrayBufferView(value),
    isBlob = is(Blob),
    isFormData = is(FormData),
    isURLSearchParams = is(URLSearchParams),
    isReadableStream = is(ReadableStream),
    /**
     * ifElse( anyPass( [ isBlob, isBufferSource, ... ] ), identity, JSON.stringify );
     * I don't know if there are performance implications to either approach but I thought this approach laid out the logic more clearly.
     *
     */
    parseData = (value: DataInit): BodyInit => {
        if (isBlob(value)) return value;
        if (isBufferSource(value)) return value as ArrayBuffer;
        if (isFormData(value)) return value;
        if (isString(value)) return value;
        if (isURLSearchParams(value)) return value;
        if (isReadableStream(value)) return value;
        return JSON.stringify(value);
    };

/**
 * Moves `data` into the URL for bodyless methods and into `body` otherwise.
 *
 * @example
 * ```ts
 * import { DataParameterHTTPInterceptor, type DataParameterInit } from '@ndigo/http';
 *
 * const interceptor = new DataParameterHTTPInterceptor();
 *
 * const post: DataParameterInit = { method: 'POST', data: '{"title":"Hello"}' };
 * interceptor.preInit(new URL('https://api.example.com/posts'), post);
 * console.log(post.body); // '{"title":"Hello"}'
 *
 * const list: DataParameterInit = { method: 'GET', data: 'page=2' };
 * const url = new URL('https://api.example.com/posts');
 * interceptor.preInit(url, list);
 * console.log(url.search); // '?page=2'
 * ```
 */
export class DataParameterHTTPInterceptor implements InitializationAwareHTTPInterceptor<DataParameterInit> {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "DataParameterHTTPInterceptor".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object DataParameterHTTPInterceptor]"
     */
    get [Symbol.toStringTag](): string {
        return 'DataParameterHTTPInterceptor';
    }

    /**
     * module:http.DataParameterHTTPInterceptor#preInit
     * @param url - The requested URL.
     * @param settings - The HTTP request settings, including the `data` setting.
     * @returns Whether or not the http request should continue execution.
     */
    preInit(url: URL, settings: DataParameterInit): boolean {
        if ('data' in settings) {
            const { data, method } = settings;
            if (method && isBodyless(method)) {
                if (data === undefined) {
                    return true;
                }
                const entries = getEntries(data);
                if (entries && likeIterable(entries)) {
                    for (const [key, value] of entries) {
                        url.searchParams.set(String(key), String(value));
                    }
                }
            } else {
                settings.body = parseData(data ?? '');
            }
        }
        return true;
    }
}
