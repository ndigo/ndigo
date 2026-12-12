/**
 * Radix-tree metadata handler mapping.
 */

import { RadixTree, RadixMatch, MultiValueMap } from '@ndigo/collections';
import { Comparator } from '@ndigo/core';
import type { HTTPMethod } from '@ndigo/http';
import { Route } from '@ndigo/router';
import { AbstractHandlerMethodMapping } from './abstract-handler-method-mapping';
import { MatchableHandlerMapping, MaybeHandler } from './abstract-handler-mapping';
import { RouteMatchResult } from './route-match-result';
import { RouteHandlerMethod } from './route-handler-method';
import { RouteMappingInfo } from './route-mapping-info';
import { hasRouteMapping } from './route-mapping';
import { setMethodNotAllowed } from './route-handler-denial';

interface RadixEntry {
    readonly handlerMethod: RouteHandlerMethod;
    readonly mapping: RouteMappingInfo;
    /**
     * The canonical ({@link canonicalizeRouteMappingPath}) key of the radix
     * node this entry lives at. Cached at registration so `_getHandler` never
     * recomputes the canonicalization per request.
     */
    readonly canonicalKey: string;
}

/**
 * Canonicalizes a route pattern to the radix node it maps to.
 *
 * Distinct spellings that the tree normalizes to one node MUST share one
 * candidate bucket, or the later registration silently shadows the earlier:
 * empty segments are dropped (`/foo` ≡ `/foo/` ≡ `//foo`) and `{name}` param
 * segments are folded to `:name` (`/a/:id` ≡ `/a/{id}`). Param labels remain
 * distinct (`:id` ≠ `:userId`).
 *
 * Greedy segments are folded uniformly to `*:<label>`: `{*name}` → `*:name`,
 * while the non-capturing spellings `{*}` and `**` (both zero-length labels in
 * the radix tree) collapse to `*:`. A bare `*` stays the single-segment
 * wildcard (distinct from every greedy label).
 *
 * This is the single source of truth for route-pattern canonicalization: both
 * the radix mapping here and the `no-duplicate-mapping` lint rule consume
 * it, so they cannot drift.
 *
 * @param path - The raw route pattern.
 * @returns The canonical key for the pattern's radix node.
 */
export const canonicalizeRouteMappingPath = (path: string): string => {
    const segments: string[] = [];
    let start = path.charCodeAt(0) === 47 /* '/' */ ? 1 : 0;
    const length = path.length;
    for (let index = start; index <= length; index++) {
        if (index === length || path.charCodeAt(index) === 47) {
            if (index > start) segments.push(path.slice(start, index));
            start = index + 1;
        }
    }
    if (segments.length === 0) return '/';
    const normalized = segments.map((segment) => {
        // `**` is the non-capturing greedy match (`''` label in the tree);
        // `{*}` folds to the same empty label.
        if (segment === '**') return '*:';
        if (segment.startsWith('{*') && segment.endsWith('}')) {
            return `*:${segment.slice(2, -1)}`;
        }
        if (segment.startsWith(':')) {
            return `:${segment.slice(1)}`;
        }
        if (segment.startsWith('{') && segment.endsWith('}')) {
            return `:${segment.slice(1, -1)}`;
        }
        return segment;
    });
    return `/${normalized.join('/')}`;
};

/**
 * Handler mapping backed by a radix tree of metadata-discovered handler methods.
 *
 * @example
 * ```ts
 * import { PatternsRouteCondition, RadixMetadataHandlerMapping, RouteHandlerMethod } from '@ndigo/dispatcher';
 * import { RouteMappingInfo } from '@ndigo/dispatcher';
 * import { Route } from '@ndigo/router';
 *
 * const mapping = new RadixMetadataHandlerMapping();
 * const info = new RouteMappingInfo('orders', new PatternsRouteCondition('/orders'));
 * mapping.registerMapping(info, { list: () => [] }, 'list');
 *
 * const chain = mapping.getHandler({ path: '/orders', attributes: {}, data: {} } as Route);
 * console.log(chain?.handler instanceof RouteHandlerMethod); // true
 * ```
 */
export class RadixMetadataHandlerMapping
    extends AbstractHandlerMethodMapping<RouteMappingInfo>
    implements MatchableHandlerMapping
{
    #radixTree = new RadixTree<RadixEntry>();

    /**
     * All registered candidates keyed by the canonical ({@link normalizePattern})
     * pattern — the radix node they map to.
     *
     * The radix tree holds only the first-registered entry per node (path
     * resolution sentinel). This map holds every entry so that `_getHandler`
     * can filter and disambiguate when multiple handlers share a path pattern
     * but differ by `params` or `matrixParams` conditions, and so spellings
     * that normalize to the same node (`/foo` vs `/foo/`) do not shadow each
     * other.
     */
    #candidatesByPattern = new MultiValueMap<string, RadixEntry>();

    get [Symbol.toStringTag](): string {
        return 'RadixMetadataHandlerMapping';
    }

    /**
     * Matches a route against a single registered pattern.
     *
     * @param route - The route to match.
     * @param pattern - The pattern to test.
     * @returns The match result, or `null` when the pattern does not match.
     */
    match(route: Route, pattern: string): RouteMatchResult | null {
        const info: RouteMappingInfo = new RouteMappingInfo(pattern),
            matchingInfo = info.match(route);
        if (!matchingInfo) {
            return null;
        }
        const patterns = matchingInfo.patterns();
        return new RouteMatchResult(patterns[0], route.path);
    }

    /**
     * Builds the comparator used to rank mappings for a route.
     *
     * @param route - The route being resolved.
     * @returns The comparator.
     */
    protected _getMappingComparator(route: Route): Comparator<RouteMappingInfo> {
        return {
            compare: (info1, info2) => info1.compareTo(info2, route),
        };
    }

    /**
     * Narrows a mapping to the part that matches a route.
     *
     * @param mapping - The mapping to test.
     * @param route - The route being resolved.
     * @returns The matching mapping, or `null`.
     */
    protected _getMatchingMapping(mapping: RouteMappingInfo, route: Route): RouteMappingInfo | null {
        return mapping.match(route);
    }

    /**
     * Resolves the handler for a route through the radix tree.
     *
     * @param route - The route to resolve.
     * @returns The matching handler method, or `null`.
     */
    protected override _getHandler(route: Route): RouteHandlerMethod | null {
        const { path } = route;
        const match: RadixMatch<RadixEntry> | null = this.#radixTree.lookup(path);

        if (!match) {
            return this._handleNoMatch([], path, route);
        }

        // Extract path params before filtering — all candidates share the same pattern
        // so params are the same regardless of which candidate wins.
        if (match.params) {
            route.params = match.params;
        }

        // Retrieve all handlers registered at this pattern and filter by conditions.
        // Note: we do NOT call mapping.match(route) here because the full
        // PatternsRouteCondition check uses GlobPathMatcher which does not understand
        // :param-style patterns — the radix tree already validated the path.
        // Candidates are keyed by the canonical pattern, so registrations whose
        // spellings normalize to this node all participate.
        const candidates = this.#candidatesByPattern.get(match.value.canonicalKey) ?? [];
        // Single-pass candidate selection: the hot path is usually one
        // candidate, but filter()+reduce() cost an array allocation and two
        // closures per request even then. One loop tracks the most-specific
        // mapping that passes all three conditions, and ties keep the first
        // registered candidate — identical winner semantics to the old
        // `reduce` (strictly-less-than replaces, so an equal `compareTo`
        // keeps the earlier candidate).
        let methodMismatchCandidates: RadixEntry[] | null = null;
        let winner: RadixEntry | null = null;
        let winnerMapping: RadixEntry['mapping'] | null = null;
        for (const candidate of candidates) {
            const { mapping } = candidate;
            if (mapping.queryCondition.match(route) === null) continue;
            if (mapping.matrixCondition.match(route) === null) continue;
            if (mapping.methodCondition.match(route) === null) {
                (methodMismatchCandidates ??= []).push(candidate);
                continue;
            }
            if (winnerMapping === null || mapping.compareTo(winnerMapping, route) < 0) {
                winner = candidate;
                winnerMapping = mapping;
            }
        }
        if (winner === null) {
            // RFC 9110 §15.5.6: when the path exists but no handler accepts the
            // request method, that's 405 Method Not Allowed, not 404. Distinguish
            // "path + params match, only the method differs" from a true no-match:
            // candidates that pass the non-method conditions. OPTIONS is exempt —
            // it is always allowable (RFC 9110 §9.3.7) and platform interceptors
            // (CORS preflight) finalize it, so it must reach dispatch.
            if (route.method !== 'OPTIONS' && methodMismatchCandidates !== null) {
                const allowed = [
                    ...new Set(
                        methodMismatchCandidates
                            .map(({ mapping }) => mapping.method())
                            .filter((method: HTTPMethod | undefined): method is HTTPMethod => method !== undefined)
                    ),
                ].join(', ');
                setMethodNotAllowed(route, allowed);
            }
            return this._handleNoMatch([], path, route);
        }

        // `winner` holds the single most-specific candidate from the pass above.

        this._handleMatch(winner.mapping, path, route);

        // Store pattern with radix-tree precision. Plain assignment keeps the
        // route in V8 fast-property mode; a non-enumerable defineProperty
        // forces dictionary mode and slows every later route access.
        route.pattern = match.pattern;

        return winner.handlerMethod;
    }

    /**
     * Hook invoked when no mapping matches the path.
     *
     * @param mappings - Candidate mappings (unused by the radix tree).
     * @param path - The requested path.
     * @param route - The route being resolved.
     * @returns Always `null` for the radix mapping.
     */
    protected _handleNoMatch(mappings: unknown, path: string, route: Route): RouteHandlerMethod | null {
        return null;
    }

    /**
     * Whether a value is a route-mapping handler.
     *
     * @param value - The value to inspect.
     * @returns `true` when the value (or its constructor) carries route-mapping metadata.
     */
    protected _isHandler(value: unknown): boolean {
        return (
            hasRouteMapping(value) ||
            (typeof value === 'object' &&
                value !== null &&
                'constructor' in value &&
                hasRouteMapping(value.constructor))
        );
    }

    /**
     * Stores path parameters extracted from the radix match.
     *
     * @param mapping - The winning mapping.
     * @param path - The requested path.
     * @param route - The route being resolved.
     */
    protected override _handleMatch(mapping: RouteMappingInfo, path: string, route: Route): void {
        super._handleMatch(mapping, path, route);
    }

    /**
     * Registers a mapping and its handler in the tree and candidate index.
     *
     * @param mapping - The mapping to register.
     * @param handler - The handler class or instance.
     * @param method - The handler method name.
     */
    override registerMapping(mapping: RouteMappingInfo, handler: MaybeHandler, method: string): void {
        const handlerMethod = this._createRequestHandlerMethod(handler, method);
        for (const pattern of mapping.patterns()) {
            // Key by the canonical pattern so spellings that normalize to one
            // radix node (`/foo` vs `/foo/`, `/a/:id` vs `/a/{id}`) share one
            // candidate bucket instead of shadowing each other. The tree is
            // single-entry-per-node, so only the first spelling inserts.
            // Registrations that remain equally specific after condition
            // filtering resolve first-registered-wins (`compareTo` ties keep
            // the earlier candidate) — a documented, deterministic precedence.
            const key = canonicalizeRouteMappingPath(pattern);
            if (!this.#candidatesByPattern.has(key)) {
                this.#radixTree.insert(pattern, { handlerMethod, mapping, canonicalKey: key });
            }
            // Always register in the candidates map so _getHandler can disambiguate.
            this.#candidatesByPattern.add(key, { handlerMethod, mapping, canonicalKey: key });
        }
        // Register in mappingRegistry with empty directPaths for getHandlerMethods() API compat
        this.mappingRegistry.register(
            mapping,
            handlerMethod,
            this.namingStrategy?.getName(handlerMethod, mapping) ?? '',
            []
        );
    }

    /**
     * Removes a mapping from the registry and the radix index.
     *
     * The base registry drop alone would leave the tree sentinel and the
     * candidate index serving the removed handler, so a removed route would
     * still dispatch. When other mappings still share the node, one survivor
     * is re-inserted as the tree sentinel.
     *
     * @param mapping - The mapping metadata to remove.
     */
    override unregisterMapping(mapping: RouteMappingInfo): void {
        const seen = new Set<string>();
        for (const pattern of mapping.patterns()) {
            const key = canonicalizeRouteMappingPath(pattern);
            if (seen.has(key)) {
                continue;
            }
            seen.add(key);

            const candidates = this.#candidatesByPattern.get(key);
            if (candidates !== undefined) {
                // `remove` splices the array in place; iterating backwards keeps
                // the remaining indexes valid without copying.
                for (let index = candidates.length - 1; index >= 0; index--) {
                    if (candidates[index].mapping === mapping) {
                        this.#candidatesByPattern.remove(key, candidates[index]);
                    }
                }
            }

            this.#radixTree.delete(pattern);
            const remaining = this.#candidatesByPattern.get(key);
            if (remaining !== undefined && remaining.length > 0) {
                this.#radixTree.insert(pattern, remaining[0]);
            }
        }
        super.unregisterMapping(mapping);
    }
}
