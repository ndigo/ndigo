/**
 * Route-path resolution for decorator metadata and mapping registration.
 */
import { FrameworkError } from '@ndigo/core';
import type { RoutePath } from './route-mapping';

/**
 * Resolves a static or configuration-derived route path at registration time.
 *
 * @param value - A path string or a zero-argument resolver returning one.
 * @param label - Human-readable source of the path, used in error messages.
 * @returns The resolved, non-empty route path.
 * @throws `FrameworkError` when the resolved value is not a non-empty string.
 */
export function resolveRoutePath(value: unknown, label: string): string {
    const resolved: unknown =
        typeof value === 'function' ? (value as () => unknown)() : (value as RoutePath | undefined);
    if (typeof resolved !== 'string') {
        throw new FrameworkError(`${label} must resolve to a route path string`);
    }
    if (resolved === '') {
        throw new FrameworkError('@routeMapping("") is not allowed. Use @routeMapping("/") for the root route.');
    }
    return resolved;
}
