/**
 * Environment and profile activation for the application context.
 *
 * `Environment` exposes property resolution plus active-profile management;
 * `StandardEnvironment` is the default implementation backed by property sources.
 */

import { AbstractEnvironment } from './abstract-environment.js';

/**
 * Test double for {@link StandardEnvironment}.
 *
 * Behaves exactly like the standard environment; the distinct name lets a test
 * or fixture assert which implementation a context resolved without inspecting
 * its type.
 *
 * @example
 * ```ts
 * import { MockEnvironment } from '@ndigo/context';
 *
 * const environment = new MockEnvironment();
 * environment.getPropertySources().addFirst('test', { 'db.url': 'sqlite::memory:' });
 *
 * console.log(environment.getProperty('db.url')); // 'sqlite::memory:'
 * console.log(environment.acceptsProfiles('test')); // false — no active profile
 *
 * environment.activeProfiles = ['test'];
 * console.log(environment.acceptsProfiles('test')); // true
 * ```
 */
export class MockEnvironment extends AbstractEnvironment {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "MockEnvironment".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object MockEnvironment]"
     */
    get [Symbol.toStringTag](): string {
        return 'MockEnvironment';
    }
}

/**
 * Default environment implementation used by application contexts.
 *
 * The `Symbol.toStringTag` is inherited from {@link AbstractEnvironment},
 * which exposes the active profiles (`Environment:foo,bar`).
 *
 * @example
 * ```ts
 * import { StandardEnvironment } from '@ndigo/context';
 *
 * const environment = new StandardEnvironment([{ 'server.port': 8080 }]);
 * environment.activeProfiles = ['production'];
 *
 * console.log(environment.getProperty('server.port')); // 8080
 * console.log(Object.prototype.toString.call(environment)); // '[object Environment:production]'
 * ```
 */
export class StandardEnvironment extends AbstractEnvironment {}

export * from './environment-types.js';
export * from './abstract-environment.js';
export * from './environment-guards.js';
