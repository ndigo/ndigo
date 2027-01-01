/**
 *
 * Handler-mapping enumeration for the inspect manifest. Reads the dispatcher's
 * registered mappings through the `getMappingEntries()`/`getHandlerMethods()`
 * read model and flattens them into sorted {@link InspectMapping} rows.
 */

import {
    annotationHandle,
    type CachePolicy,
    chainComparisons,
    compareBy,
    FrameworkError,
    stringComparator,
} from '@ndigo/core';
import { defaultToolName, getToolMapping, getToolMappingUI, isSocketMapping } from '@ndigo/dispatcher';
import type { RouteHandlerMethod, RouteMappingInfo } from '@ndigo/dispatcher';
import type {
    InspectDispatcherLike,
    InspectHandler,
    InspectMapping,
    InspectMappingTable,
    InspectParameter,
    MappingSource,
} from './types';

const SEPARATOR = '\u0000';

/** Reads `@apiDocs` metadata without depending on `@ndigo/openapi` (same annotation key). */
const apiDocsMetadata = annotationHandle<{ cachePolicy?: CachePolicy }>('api:docs');

function cachePolicyOf(handlerMethod: RouteHandlerMethod): CachePolicy | undefined {
    return apiDocsMetadata.of(handlerMethod.handler, handlerMethod.method)?.cachePolicy;
}

/**
 * The handler class name, falling back to `Object` for anonymous handlers.
 */
function classNameOf(handler: unknown): string {
    const name = (handler as { constructor?: { name?: string } } | null | undefined)?.constructor?.name;
    return name !== undefined && name.length > 0 ? name : 'Object';
}

/**
 * The parameter rows a handler method declares (name + binding source).
 *
 * Whole-source extractors (`validatedBody(schema)`, `bodyValue()`) carry no
 * source name — the row falls back to the `@parameters` map key the runtime
 * already uses for error details, so `ndigo inspect` never prints an empty
 * name where the 422 says `'body'`.
 */
function parameterRows(handlerMethod: RouteHandlerMethod): InspectParameter[] {
    const parameters = handlerMethod.parameters ?? [];
    return parameters.map((parameter) => ({
        name: parameter.name === '' ? parameter.parameterName : parameter.name,
        source: String(parameter.type),
    }));
}

/**
 * Whether the handler method is a WebSocket endpoint (`@socketMapping`).
 * Metadata may be absent on synthetic mappings; absence is not an error.
 */
function isSocketHandler(handlerMethod: RouteHandlerMethod): boolean {
    try {
        return isSocketMapping(handlerMethod.handler, handlerMethod.method);
    } catch {
        return false;
    }
}

/**
 * The projected MCP tool facts, when the handler declares `@toolMapping`.
 * Uses the same default-name rule as the MCP projector.
 */
function toolOf(handlerMethod: RouteHandlerMethod): { name: string; readOnly: boolean; ui?: string } | undefined {
    const metadata = getToolMapping(handlerMethod.handler, handlerMethod.method);
    if (metadata === undefined) return undefined;
    const ui = getToolMappingUI(metadata)?.resourceUri;
    return {
        name: metadata.name ?? defaultToolName(handlerMethod.method),
        readOnly: metadata.readOnly === true,
        ...(ui === undefined ? {} : { ui }),
    };
}

/**
 * Expand one registered mapping into rows — one per pattern it claims.
 */
function conditionExpressions(
    condition: { readonly expressions?: Iterable<{ toString(): string }> } | undefined
): string[] {
    return [...(condition?.expressions ?? [])].map((expression) => expression.toString());
}

function mappingsFor(info: RouteMappingInfo, handlerMethod: RouteHandlerMethod): InspectMapping[] {
    const patterns = info.patterns ? info.patterns() : [...(info.patternsCondition?.patterns ?? [])];
    if (patterns.length === 0) return [];

    const method = info.method ? info.method() : info.methodCondition?.method;
    const queryParams = info.queryParams ? info.queryParams() : conditionExpressions(info.queryCondition);
    const matrixParams = info.matrixParams ? info.matrixParams() : conditionExpressions(info.matrixCondition);
    const explicitName = typeof info.explicitName === 'string' ? info.explicitName : '';
    const handler: InspectHandler = { class: classNameOf(handlerMethod.handler), method: handlerMethod.method };
    const parameters = parameterRows(handlerMethod);
    const socket = isSocketHandler(handlerMethod);
    const tool = toolOf(handlerMethod);
    const cachePolicy = cachePolicyOf(handlerMethod);

    return patterns.map((pattern) => {
        const row: InspectMapping = { pattern, handler };
        if (explicitName !== '') row.name = explicitName;
        if (method !== undefined) row.httpMethods = [method];
        if (queryParams.length > 0) row.queryParams = queryParams;
        if (matrixParams.length > 0) row.matrixParams = matrixParams;
        if (socket) row.socket = true;
        if (tool !== undefined) {
            row.tool = tool.name;
            // Omitted for mutating tools, like `socket`: absence means false.
            if (tool.readOnly) row.toolReadOnly = true;
            if (tool.ui !== undefined) row.toolUi = tool.ui;
        }
        if (parameters.length > 0) row.parameters = parameters;
        if (cachePolicy !== undefined) row.cachePolicy = cachePolicy;
        return row;
    });
}

/**
 * Row identity for de-duplication: pattern + name + methods + conditions +
 * socket + handler.
 */
function mappingKey(row: InspectMapping): string {
    return [
        row.pattern,
        row.name ?? '',
        row.httpMethods?.join(',') ?? '',
        row.queryParams?.join(',') ?? '',
        row.matrixParams?.join(',') ?? '',
        row.socket === true ? 'socket' : '',
        row.handler.class,
        row.handler.method,
    ].join(SEPARATOR);
}

/**
 * Enumerate the mappings one mapping table exposes, preferring the
 * `getMappingEntries()` seam and falling back to `getHandlerMethods()`.
 */
function collectTable(table: InspectMappingTable): InspectMapping[] {
    const rows: InspectMapping[] = [];
    if (typeof table.getMappingEntries === 'function') {
        for (const entry of table.getMappingEntries()) {
            rows.push(...mappingsFor(entry.mapping, entry.handlerMethod));
        }
    } else if (typeof table.getHandlerMethods === 'function') {
        for (const [mapping, handlerMethod] of table.getHandlerMethods()) {
            rows.push(...mappingsFor(mapping, handlerMethod));
        }
    }
    return rows;
}

/**
 * Normalize a dispatcher-like source into the mapping tables it carries.
 */
function tablesOf(source: MappingSource): InspectMappingTable[] {
    if (Array.isArray(source)) return source as InspectMappingTable[];
    if (typeof (source as InspectDispatcherLike).handlerMappings !== 'undefined') {
        return (source as InspectDispatcherLike).handlerMappings as InspectMappingTable[];
    }
    return [source as InspectMappingTable];
}

/**
 * Enumerate the registered handler mappings from a mapping source.
 *
 * A dispatcher contributes its `handlerMappings` collection (only entries
 * exposing a mapping read model are read); an array or single table is read
 * directly. Rows are de-duplicated (first registration wins, mirroring
 * dispatch precedence) and sorted by pattern, then handler class, then method.
 *
 * `undefined` means "no mappings" (the optional input) and yields `[]`. An
 * explicit `null` is a caller error and fails fast with a {@link FrameworkError}
 * naming the accepted shapes, rather than an opaque `TypeError` from probing
 * the null source.
 *
 * @param source - The mapping source, `undefined` for no mappings, or `null`
 *   (rejected).
 * @returns The sorted mapping rows.
 * @throws When `source` is `null`.
 *
 * @example
 * ```ts
 * const rows = collectMappings(dispatcher);
 * console.log(rows.map((r) => r.pattern));
 * ```
 */
export function collectMappings(source?: MappingSource | null): InspectMapping[] {
    if (source === undefined) return [];
    if (source === null) {
        throw new FrameworkError(
            '@ndigo/inspect collectMappings: expected a mapping source — a dispatcher (with a `handlerMappings` ' +
                'collection), an array of mapping tables, or a single mapping table — but received null. ' +
                'Pass undefined to inspect no mappings.'
        );
    }

    const rows = new Map<string, InspectMapping>();
    for (const table of tablesOf(source)) {
        for (const row of collectTable(table)) {
            const key = mappingKey(row);
            if (!rows.has(key)) rows.set(key, row);
        }
    }

    return [...rows.values()].sort(
        chainComparisons(
            compareBy((row) => row.pattern, stringComparator.compare),
            compareBy((row) => row.handler.class, stringComparator.compare),
            compareBy((row) => row.handler.method, stringComparator.compare),
            compareBy((row) => row.httpMethods?.join(',') ?? '', stringComparator.compare),
            compareBy((row) => row.name ?? '', stringComparator.compare),
            compareBy((row) => row.queryParams?.join(',') ?? '', stringComparator.compare),
            compareBy((row) => row.matrixParams?.join(',') ?? '', stringComparator.compare)
        )
    );
}
