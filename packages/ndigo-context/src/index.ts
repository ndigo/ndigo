/**
 * Barrel re-exporting the context package surface.
 *
 * @example
 * ```ts
 * import { GenericApplicationContext, StandardEnvironment } from '@ndigo/context';
 *
 * const context = new GenericApplicationContext('api');
 * const environment = new StandardEnvironment();
 *
 * environment.getPropertySources().addFirst('defaults', { server: { port: 8080 } });
 * context.setEnvironment(environment);
 *
 * console.log(context.environment.getProperty('server.port')); // 8080
 * ```
 */
export * from './context';
export * from './context-events';
export * from './context-hierarchy';
export * from './configuration';
export * from './configuration-metadata';
export * from './environment';
export * from './event-emitter';
export * from './event-gateway';
export * from './feature-context-mount-manager';
export * from './cli-arguments';
export * from './placeholder-resolver';
export * from './customizer';
export * from './environment-schema';
export * from './property-source';
export * from './property-sources';
export * from './shared-dependency-registry';
export * from './property-resolver';
export * from './redaction';
export * from './remote-property-source';
export * from './resource';
export * from './schema-config';
export * from './secret-cipher';
export * from './secret-scheme-registry';
export { ContextToken, isContextToken } from '@ndigo/factory';
export { getScope, hasScope, RefreshScope, refreshScope } from '@ndigo/factory';
export { EntryRegistryProcessor, likeEntryRegistryProcessor, Registry } from '@ndigo/factory';
// The lifecycle vocabulary an application entry implements. It lives in
// @ndigo/factory, which apps do not depend on directly; the context is where
// apps meet it (refresh and close drive these contracts).
export type { AsyncDestroyable, Destroyable, Initializable, Lifecycle, ManagedLifecycle, Phased } from '@ndigo/factory';
export { likeDestroyable, likeInitializable, likeLifecycle, likeManagedLifecycle, likePhased } from '@ndigo/factory';
export { getEnv, isDevMode } from '@ndigo/util';
