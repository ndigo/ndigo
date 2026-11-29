/**
 * Public API of `@ndigo/host` — the centralized micro frontend host.
 *
 * @example
 * ```ts
 * import { HostManager, HOST_MANAGER_TOKEN } from '@ndigo/host';
 * import { GenericApplicationContext } from '@ndigo/context';
 *
 * const shell = new GenericApplicationContext('shell');
 * const host = new HostManager(shell);
 * shell.setValue(HOST_MANAGER_TOKEN, host);
 * host.registerFeature({ name: 'catalog', prefix: '/catalog' });
 *
 * console.log(shell.getValue(HOST_MANAGER_TOKEN) === host); // true
 * console.log(host.navigate('/catalog/items')); // true
 * console.log(host.activeFeature); // 'catalog'
 * ```
 */
export * from './host-manager';
