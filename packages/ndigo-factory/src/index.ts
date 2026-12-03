/**
 * Public API of `@ndigo/factory` — factories, scopes, and lifecycle.
 *
 * @example
 * ```ts
 * import { ContextToken, DefaultFactory, SingletonScope } from '@ndigo/factory';
 *
 * const factory = new DefaultFactory();
 * factory.registerScope('singleton', new SingletonScope());
 *
 * const database = new ContextToken<{ query(sql: string): string[] }>('database');
 * factory.setValue(database, { query: (sql) => [`rows for ${sql}`] });
 *
 * console.log(factory.getValue(database).query('select 1')); // ['rows for select 1']
 * ```
 */
export * from './aware';
export * from './context-tokens';
export * from './disposable';
export * from './aware-injection';
export * from './lifecycle-annotations';
export * from './entry-processor';
export * from './factory';
export * from './lifecycle';
export * from './registry';
export * from './scope';
