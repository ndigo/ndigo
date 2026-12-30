/**
 * Public API of `@ndigo/boot` — application bootstrap.
 *
 * @example
 * ```ts
 * import { ApplicationBuilder, configurationProperties, property } from '@ndigo/boot';
 *
 * @configurationProperties('server')
 * class ServerConfig {
 *     @property('port', Number) port = 0;
 * }
 *
 * // No platform auto-configuration is registered: boot builds an inert context (no server, no file reads).
 * const builder = new ApplicationBuilder([ServerConfig]).properties({ server: { port: 8080 } });
 * const context = await builder.build().run();
 *
 * console.log(context.getValue<ServerConfig>('serverConfig').port); // 8080
 * console.log(context.isActive); // true
 * ```
 */
export * from './application';
export * from './application-builder';
export * from './application-refresh-scope';
export * from './configuration-properties';
export * from './configuration-properties-registration';
export * from './config-file-loader';
export * from './config-server-environment';
export * from './precedence';
export { ConfigFileReader } from '@ndigo/context';
