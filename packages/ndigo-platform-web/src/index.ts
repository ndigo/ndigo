/**
 * Browser platform integration: dispatcher, router, and web components.
 *
 * @example
 * ```ts
 * import { FetchCredentialsHTTPInterceptor, RetryOnOfflineHTTPInterceptor } from '@ndigo/platform-web';
 * import { HTTP } from '@ndigo/http';
 *
 * const credentials = new FetchCredentialsHTTPInterceptor({ credentials: 'include' });
 * const retry = new RetryOnOfflineHTTPInterceptor({ maxRetries: 3 });
 * const http = new HTTP([credentials, retry]);
 *
 * const outgoing = await credentials.preRequest(new Request('https://api.example.com/data'), http);
 *
 * console.log(http.interceptors.length); // 2
 * console.log(String(http.interceptors[1])); // '[object RetryOnOfflineHTTPInterceptor]'
 * if (outgoing instanceof Request) console.log(outgoing.credentials); // 'include'
 * ```
 */
export * from './browser-environment';
export {
    argumentValueConverters,
    createOptionalConverter,
    createStringSplitConverter,
    identityArgumentValueConverter,
    resolveConverter,
    toBooleanValue,
    toDateValue,
    toJSONStringValue,
    toNumberValue,
} from '@ndigo/dispatcher';
export type {
    ArgumentValueConversionContext,
    ArgumentValueConverter,
    ArgumentValueConverterRegistry,
    ConverterResolutionOptions,
    ResolverConverterOption,
} from '@ndigo/dispatcher';
export * from './data-binding-argument-resolver';
export * from './configure-argument-resolvers';
export * from './configure-converter-registry';
export * from './cookie-argument-resolver';
export * from './cookie-language-resolver';
export * from './cookie-theme-resolver';
export * from './cookies';
export * from './locale';
export * from './history-state-argument-resolver';
export * from './browser-storage-argument-resolver';
export * from './hash-router';
export * from './web-application';
export * from './view-regions';
export * from './browser-router';
export * from './browser-dispatcher';
export * from './web-auto-configuration';
export * from './browser-theme';
export * from './offline-interceptor';
export * from './fetch-credentials';
export * from './retry-on-offline-interceptor';
export * from './online-reconnect-trigger';
export * from './local-storage-resource-loader';
export * from './indexeddb-resource-loader';
