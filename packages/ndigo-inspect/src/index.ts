/**
 * Public entry point for `@ndigo/inspect` — the programmatic manifest
 * generator. `inspectApplication()` produces a deterministic, versioned JSON
 * description of a running application: identity, routes, handler mappings,
 * declared configuration keys (values are never read or emitted), and job
 * handlers (the handler function is never carried).
 *
 * Routes and mappings default to the context's own registrations; explicit
 * inputs win.
 *
 * `ndigo inspect` (and `ndigo routes --json`) runs the app's `inspect` script,
 * which prints this manifest; the demo entry point is
 * `pnpm --filter @ndigo/api inspect`.
 *
 * @example
 * ```ts
 * import { inspectApplication, type InspectManifest } from '@ndigo/inspect';
 * import { GenericApplicationContext } from '@ndigo/context';
 *
 * const context = new GenericApplicationContext('orders-api');
 * const manifest: InspectManifest = inspectApplication({
 *     context,
 *     routes: [
 *         { name: 'orders.byId', path: '/orders/{id}' },
 *         { name: 'orders.list', path: '/orders' },
 *     ],
 *     now: '2026-01-01T00:00:00.000Z', // pin generatedAt for byte-identical output
 * });
 *
 * console.log(manifest.version); // 1
 * console.log(manifest.app.name); // 'orders-api'
 * console.log(manifest.routes.map((route) => route.name)); // ['orders.byId', 'orders.list']
 * ```
 */

export { inspectApplication } from './inspect-application';
export { collectJobs } from './jobs';
export type {
    InspectApp,
    InspectConfigEntry,
    InspectDispatcherLike,
    InspectHandler,
    InspectInput,
    InspectJob,
    InspectJobHandlerLike,
    InspectJobSource,
    InspectManagement,
    InspectManagementEndpoint,
    InspectManifest,
    InspectManifestVersion,
    InspectMapping,
    InspectMappingTable,
    InspectParameter,
    InspectRoute,
    MappingSource,
    RouteSource,
} from './types';
