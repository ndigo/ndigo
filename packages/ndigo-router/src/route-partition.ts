/**
 * Route partition definitions.
 */
const normalizePath = (path: string): string => {
    if (!path || path === '/') {
        return '/';
    }

    const prefixedPath = path.startsWith('/') ? path : `/${path}`;

    return prefixedPath.endsWith('/') ? prefixedPath.slice(0, -1) : prefixedPath;
};

/**
 * The path component of a request target: query and fragment removed, so
 * partition matching is not defeated by `?x=1`.
 */
const pathOnly = (path: string): string => path.split(/[?#]/)[0] ?? path;

/** Splits a request target into its path and its `?query`/`#fragment` tail. */
const splitTarget = (path: string): [path: string, tail: string] => {
    const index = path.search(/[?#]/);
    return index === -1 ? [path, ''] : [path.slice(0, index), path.slice(index)];
};

/**
 * Normalize a route partition prefix.
 *
 * @param prefix - The partition prefix to normalize.
 * @returns A normalized partition prefix.
 */
export const normalizePartitionPrefix = (prefix: string): string => normalizePath(prefix);

/**
 * Determine whether `path` belongs to `prefix` partition.
 *
 * @param path - The full shell route path.
 * @param prefix - The feature partition prefix.
 * @returns Whether `path` belongs to `prefix`.
 */
export const matchesPartitionPath = (path: string, prefix: string): boolean => {
    const normalizedPath = normalizePath(pathOnly(path));
    const normalizedPrefix = normalizePartitionPrefix(prefix);

    if (normalizedPrefix === '/') {
        return true;
    }

    return normalizedPath === normalizedPrefix || normalizedPath.startsWith(`${normalizedPrefix}/`);
};

/**
 * Strip a shell partition prefix from a full route path to produce feature-local route.
 *
 * @param path - The full shell route path.
 * @param prefix - The feature partition prefix.
 * @returns The feature-local route (always rooted with `/`).
 */
export const stripPartitionPrefix = (path: string, prefix: string): string => {
    const [target, tail] = splitTarget(path);
    const normalizedPath = normalizePath(target);
    const normalizedPrefix = normalizePartitionPrefix(prefix);

    if (normalizedPrefix === '/') {
        return `${normalizedPath}${tail}`;
    }

    if (!matchesPartitionPath(normalizedPath, normalizedPrefix)) {
        return `${normalizedPath}${tail}`;
    }

    const stripped = normalizedPath.slice(normalizedPrefix.length);

    return `${stripped.length ? stripped : '/'}${tail}`;
};

/**
 * Restore a shell partition prefix for a feature-local route path.
 *
 * @param path - The feature-local route path.
 * @param prefix - The feature partition prefix.
 * @returns The full shell route path.
 */
export const restorePartitionPrefix = (path: string, prefix: string): string => {
    const normalizedPath = normalizePath(path);
    const normalizedPrefix = normalizePartitionPrefix(prefix);

    if (normalizedPrefix === '/') {
        return normalizedPath;
    }

    if (normalizedPath === '/') {
        return normalizedPrefix;
    }

    if (matchesPartitionPath(normalizedPath, normalizedPrefix)) {
        return normalizedPath;
    }

    return `${normalizedPrefix}${normalizedPath}`;
};
