/**
 * HTTP client with interceptor support and convenience verb helpers.
 *
 * Public API of `@ndigo/http`: the `HTTP` client, header value objects,
 * interceptors, status codes, and execution chain.
 *
 * @example
 * ```ts
 * import { HeaderHTTPInterceptor, HTTP } from '@ndigo/http';
 *
 * const interceptor = new HeaderHTTPInterceptor({ csrfToken: 'tok-123', channelId: 'web' });
 * const http = HTTP.create({
 *     baseURL: 'https://api.example.com/',
 *     interceptors: [interceptor],
 * });
 *
 * const request = await interceptor.preRequest(new Request(new URL('/users', http.settings.baseURL)), http);
 *
 * console.log(http.interceptors.length); // 1
 * console.log(request.url); // 'https://api.example.com/users'
 * console.log(request.headers.get('X-CSRF-Token')); // 'tok-123'
 * console.log(request.headers.get('X-Channel-ID')); // 'web'
 * ```
 */

import * as HTTPHeaders from './http-headers';
import * as ResponseStatuses from './response-statuses';
import ResponseStatus from './response-status';

export * from './http';
export * from './response-error';
export * from './http-header';
export * from './authorization-header';
export * from './content-type-header';
export * from './set-cookie-header';
export * from './interceptors';
export { ResponseStatus };
export { ResponseStatuses };
export * from './problem-types';
export * from './transformers';
export * from './http-headers';
export { HTTPHeaders };
export { default as QueryString } from './query-string';
export { default as MatrixString } from './matrix-string';
export * from './context-tokens';
export { AsHTTPAware, likeHTTPAware, type HTTPAware } from './http-client';
