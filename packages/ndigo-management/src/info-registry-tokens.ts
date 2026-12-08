/**
 * Context token for the shared info registry.
 */
import { ContextToken } from '@ndigo/context';
import { InfoRegistry } from './info';

/**
 * Context token for the shared {@link InfoRegistry} that the `/info`
 * endpoint reads. `ManagementAutoConfiguration` registers one with the
 * built-in runtime and framework contributors; apps register their own
 * app/git metadata on it.
 *
 * @example
 * ```ts
 * import { GenericApplicationContext } from '@ndigo/context';
 * import { INFO_REGISTRY, type InfoRegistry } from '@ndigo/management';
 *
 * const context = new GenericApplicationContext('app');
 * const registry = context.getValue<InfoRegistry>(INFO_REGISTRY);
 * registry.register({ name: 'git', contribute: () => ({ git: { commit: 'abc123' } }) });
 * ```
 */
export const INFO_REGISTRY = new ContextToken<InfoRegistry>('infoRegistry');
