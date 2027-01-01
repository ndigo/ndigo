/**
 * OpenAPI 3.0.3 spec generation from dispatch metadata.
 *
 * The generator walks `RouteHandlerMapping.getHandlerMethods()` — the exact
 * table dispatch uses — so the document cannot drift from behavior. Nothing
 * is parsed: patterns, method conditions, resolved `MethodParameter`s and
 * the zod schemas `validatedBy` carries are all runtime metadata the
 * framework already holds.
 */

import type { HTTPMethod } from '@ndigo/http';
import {
    type RouteHandlerMethod,
    type RouteMappingInfo,
    MethodParameterType,
    type MethodParameter,
} from '@ndigo/dispatcher';
import { getApiDocs, type APIDocsMetadata } from './api-docs';
import type {
    OpenAPIDocument,
    OpenAPIGeneratorOptions,
    OpenAPIOperation,
    OpenAPIParameter,
    OpenAPIPathItem,
    OpenAPIResponse,
    OpenAPISchemaObject,
    RouteMappingTable,
} from './spec-types.js';
import { SchemaComponents, type SchemaProjectionSite } from './_schema-components.js';
import { greedyParameterNames, responseDocsOf, translatePath, typeSchemaOf } from './_spec-helpers.js';

/** The handler class name, falling back to `Object` for anonymous handlers. */
function classNameOf(handler: unknown): string {
    const name = (handler as { constructor?: { name?: string } } | null | undefined)?.constructor?.name;
    return name !== undefined && name.length > 0 ? name : 'Object';
}

/** Structural (older/duck-typed) RouteMappingInfo view used for fallback reads. */
interface StructuralMappingInfo {
    readonly patterns?: () => string[];
    readonly patternsCondition?: { readonly patterns?: Iterable<string> };
    readonly method?: () => string | undefined;
    readonly methodCondition?: { readonly method?: string };
    readonly queryParams?: () => string[];
    readonly queryCondition?: { readonly expressions?: Iterable<{ toString(): string }> };
    readonly matrixParams?: () => string[];
    readonly matrixCondition?: { readonly expressions?: Iterable<{ toString(): string }> };
    readonly explicitName?: string;
}

/** Reads a mapping's patterns through the public read model or structural fallback. */
function patternsOf(info: RouteMappingInfo): string[] {
    const structural = info as unknown as StructuralMappingInfo;
    if (typeof structural.patterns === 'function') return structural.patterns();
    return [...(structural.patternsCondition?.patterns ?? [])];
}

/** Reads a mapping's method through the public read model or structural fallback. */
function methodOf(info: RouteMappingInfo): HTTPMethod | undefined {
    const structural = info as unknown as StructuralMappingInfo;
    if (typeof structural.method === 'function') return structural.method() as HTTPMethod | undefined;
    return structural.methodCondition?.method as HTTPMethod | undefined;
}

/** Reads a mapping's query-condition expressions. */
function queryParamsOf(info: RouteMappingInfo): string[] {
    const structural = info as unknown as StructuralMappingInfo;
    if (typeof structural.queryParams === 'function') return structural.queryParams();
    return [...(structural.queryCondition?.expressions ?? [])].map((expression) => expression.toString());
}

/** Reads a mapping's matrix-condition expressions. */
function matrixParamsOf(info: RouteMappingInfo): string[] {
    const structural = info as unknown as StructuralMappingInfo;
    if (typeof structural.matrixParams === 'function') return structural.matrixParams();
    return [...(structural.matrixCondition?.expressions ?? [])].map((expression) => expression.toString());
}

/** Reads an explicit mapping name, or `''` when derived/structural. */
function explicitNameOf(info: RouteMappingInfo): string {
    const name = (info as unknown as StructuralMappingInfo).explicitName;
    return typeof name === 'string' ? name : '';
}

/** The handler class and method label used in generation diagnostics. */
function handlerLabelOf(handlerMethod: RouteHandlerMethod): string {
    return `${classNameOf(handlerMethod.handler)}.${handlerMethod.method}`;
}

/** One registered mapping variant before grouping by path + method. */
interface VariantEntry {
    readonly info: RouteMappingInfo;
    readonly handlerMethod: RouteHandlerMethod;
    readonly httpMethod: HTTPMethod;
    readonly path: string;
    readonly pattern: string;
    readonly docs: APIDocsMetadata | undefined;
}

/**
 * Builds OpenAPI documents from the framework's route tables.
 *
 * Thread-safe and pure: `generate` reads dispatch metadata and returns a
 * fresh document; nothing is cached on the instance.
 *
 * @example
 * ```ts
 * import { OpenAPISpecGenerator } from '@ndigo/openapi';
 *
 * const generator = new OpenAPISpecGenerator();
 * const document = generator.generate([], { title: 'Orders API', version: '1.0.0' });
 *
 * console.log(document.openapi); // '3.0.3'
 * console.log(document.info); // { title: 'Orders API', version: '1.0.0' }
 * console.log(document.paths); // {} — no mappings projected
 * ```
 */
export class OpenAPISpecGenerator {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "OpenAPISpecGenerator".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object OpenAPISpecGenerator]"
     */
    get [Symbol.toStringTag](): string {
        return 'OpenAPISpecGenerator';
    }

    /**
     * Generate the API document for the given handler mappings.
     *
     * @param mappings - The registered mappings, in dispatch order (first
     *   mapping wins, mirroring the strategy's precedence).
     * @param options - Document options + filters.
     * @returns The OpenAPI 3.0.3 document.
     *
     * @example
     * ```ts
     * const generator = new OpenAPISpecGenerator();
     * const document = generator.generate(mappings, { title: 'My API' });
     * ```
     */
    generate(mappings: readonly RouteMappingTable[], options: OpenAPIGeneratorOptions = {}): OpenAPIDocument {
        const components = new SchemaComponents();
        const groups = new Map<string, VariantEntry[]>();
        const seenVariants = new Set<string>();

        for (const mapping of mappings) {
            for (const [info, handlerMethod] of mapping.getHandlerMethods()) {
                const httpMethod = methodOf(info);
                if (httpMethod === undefined) continue; // methodless catch-alls
                if (info.accessCondition?.access === 'private') continue;

                const docs = getApiDocs(handlerMethod.handler, handlerMethod.method);
                if (docs?.hidden) continue;
                if (options.include !== undefined && !options.include(mapping, handlerMethod)) continue;

                const queryParams = queryParamsOf(info);
                const matrixParams = matrixParamsOf(info);
                for (const pattern of patternsOf(info)) {
                    const path = translatePath(pattern);
                    if (path === null) continue;
                    if (options.excludePaths?.includes(path)) continue;
                    // Identical variants (overlapping mappings re-detecting the
                    // same controller method) collapse; distinct condition
                    // variants share the group instead of being dropped.
                    const variantKey = [
                        httpMethod,
                        path,
                        queryParams.join(','),
                        matrixParams.join(','),
                        explicitNameOf(info),
                        classNameOf(handlerMethod.handler),
                        handlerMethod.method,
                    ].join('\u0000');
                    if (seenVariants.has(variantKey)) continue;
                    seenVariants.add(variantKey);
                    const groupKey = `${httpMethod} ${path}`;
                    let group = groups.get(groupKey);
                    if (group === undefined) {
                        group = [];
                        groups.set(groupKey, group);
                    }
                    group.push({ info, handlerMethod, httpMethod, path, pattern, docs });
                }
            }
        }

        const paths: Record<string, OpenAPIPathItem> = {};
        for (const group of groups.values()) {
            // Reserve explicit @apiDocs operationIds first so generated
            // fallbacks stay unique within the path+method group.
            const usedOperationIds = new Set<string>();
            for (const entry of group) {
                const explicit = entry.docs?.operationId;
                if (explicit !== undefined) usedOperationIds.add(explicit);
            }
            const operations: OpenAPIOperation[] = [];
            for (const entry of group) {
                let fallback = entry.docs?.operationId ?? `${entry.httpMethod.toLowerCase()}-${entry.path}`;
                if (entry.docs?.operationId === undefined) {
                    if (usedOperationIds.has(fallback)) {
                        const base = `${fallback}-${entry.handlerMethod.method}`;
                        fallback = base;
                        let suffix = 2;
                        while (usedOperationIds.has(fallback)) {
                            fallback = `${base}-${suffix}`;
                            suffix += 1;
                        }
                    }
                    usedOperationIds.add(fallback);
                }
                operations.push(
                    this.#buildOperation(
                        entry.info,
                        entry.handlerMethod,
                        entry.httpMethod,
                        entry.path,
                        entry.pattern,
                        entry.docs,
                        components,
                        fallback
                    )
                );
            }
            const [base, ...variants] = operations;
            const first = group[0];
            if (base === undefined || first === undefined) continue;
            if (variants.length > 0) base['x-ndigo-variants'] = variants;
            paths[first.path] ??= {};
            paths[first.path][first.httpMethod.toLowerCase()] = base;
        }

        const document: OpenAPIDocument = {
            openapi: '3.0.3',
            info: {
                title: options.title ?? 'API',
                version: options.version ?? '0.0.0',
            },
            paths,
        };
        if (options.description !== undefined) document.info.description = options.description;
        if (options.servers !== undefined && options.servers.length > 0) {
            document.servers = options.servers.map((url) => ({ url }));
        }
        if (options.security !== undefined && options.security.length > 0) {
            document.security = options.security.map((name) => ({ [name]: [] }));
        }
        const securitySchemes = options.securitySchemes;
        const hasSecuritySchemes = securitySchemes !== undefined && Object.keys(securitySchemes).length > 0;
        if (components.size > 0 || hasSecuritySchemes) {
            document.components = { schemas: components.schemas };
            if (hasSecuritySchemes) document.components.securitySchemes = securitySchemes;
        }
        return document;
    }

    #buildOperation(
        info: RouteMappingInfo,
        handlerMethod: RouteHandlerMethod,
        method: HTTPMethod,
        path: string,
        pattern: string,
        docs: APIDocsMetadata | undefined,
        components: SchemaComponents,
        fallbackOperationId: string
    ): OpenAPIOperation {
        const operation: OpenAPIOperation = { responses: {} };
        const siteOf = (location: string): SchemaProjectionSite => ({
            route: `${method} ${path}`,
            handler: handlerLabelOf(handlerMethod),
            location,
        });
        if (docs !== undefined) {
            if (docs.operationId !== undefined) operation.operationId = docs.operationId;
            if (docs.summary !== undefined) operation.summary = docs.summary;
            if (docs.description !== undefined) operation.description = docs.description;
            if (docs.tags !== undefined && docs.tags.length > 0) operation.tags = docs.tags;
            if (docs.deprecated !== undefined) operation.deprecated = docs.deprecated;
            if (docs.security !== undefined) {
                operation.security = docs.security.map((name) => ({ [name]: [] }));
            }
            if (docs.cachePolicy !== undefined) {
                operation['x-ndigo-cachePolicy'] = docs.cachePolicy;
            }
        }
        if (operation.operationId === undefined) operation.operationId = fallbackOperationId;
        const operationId = operation.operationId;
        operation['x-ndigo-handler'] = { class: classNameOf(handlerMethod.handler), method: handlerMethod.method };
        const explicitName = explicitNameOf(info);
        if (explicitName !== '') operation['x-ndigo-mappingName'] = explicitName;
        if (docs?.responses !== undefined && Object.keys(docs.responses).length > 0) {
            // Declared responses REPLACE the implicit `200 OK` — the handler's
            // own set is authoritative.
            for (const [status, entry] of Object.entries(docs.responses)) {
                const { description, schema } = responseDocsOf(entry);
                const response: OpenAPIResponse = { description };
                if (schema !== undefined) {
                    response.content = {
                        'application/json': {
                            schema: components.embed(
                                schema,
                                `${operationId}-${status}`,
                                siteOf(
                                    `response ${status} schema (responses['${status}'].content['application/json'].schema)`
                                )
                            ),
                        },
                    };
                }
                operation.responses[status] = response;
            }
        } else {
            operation.responses['200'] = { description: 'OK' };
        }

        // Framework conditions the OpenAPI model cannot express are carried
        // as x-ndigo extensions instead of silently dropped.
        const matrixParams = matrixParamsOf(info);
        if (matrixParams.length > 0) operation['x-ndigo-matrixParams'] = matrixParams;
        const queryParams = queryParamsOf(info);
        if (queryParams.length > 0) operation['x-ndigo-queryParams'] = queryParams;

        const parameters: OpenAPIParameter[] = [];
        for (const parameter of handlerMethod.parameters) {
            const location = this.#locationOf(parameter);
            if (location !== null) {
                parameters.push(this.#parameterOf(parameter, location, components, operationId, siteOf));
                continue;
            }
            if (MethodParameterType.BODY.equals(parameter.type)) {
                operation.requestBody = {
                    required: parameter.required,
                    content: {
                        'application/json': {
                            schema: this.#schemaOf(
                                parameter,
                                components,
                                `${operationId}-body`,
                                siteOf("request body schema (requestBody.content['application/json'].schema)")
                            ),
                        },
                    },
                };
                continue;
            }
            if (
                MethodParameterType.MULTIPART_FILE.equals(parameter.type) ||
                MethodParameterType.REQUEST_PART.equals(parameter.type)
            ) {
                this.#addMultipartPart(operation, parameter, components, operationId, siteOf);
            }
        }

        // OpenAPI 3.0 requires every path template variable to be declared as
        // a `path` parameter; a route need not extract every variable the
        // router matches on (`/files/:id/download` with no `pathVariable`).
        const pathNames = new Set(
            parameters.filter((parameter) => parameter.in === 'path').map((parameter) => parameter.name)
        );
        for (const match of path.matchAll(/\{([^{}]+)\}/g)) {
            if (pathNames.has(match[1])) continue;
            pathNames.add(match[1]);
            parameters.push({ name: match[1], in: 'path', required: true, schema: { type: 'string' } });
        }

        // OpenAPI has no `{*name}` cross-segment template syntax: a greedy
        // capture is represented by the named path parameter plus explicit
        // greedy metadata and the literal route pattern.
        const greedyNames = greedyParameterNames(pattern);
        if (greedyNames.length > 0) {
            operation['x-ndigo-routePattern'] = pattern.startsWith('/') ? pattern : `/${pattern}`;
            for (const parameter of parameters) {
                if (parameter.in !== 'path' || !greedyNames.includes(parameter.name)) continue;
                parameter['x-ndigo-greedy'] = true;
                parameter.description ??=
                    `Greedy wildcard capture (\`{*${parameter.name}}\`): matches zero or more path segments, ` +
                    'including `/`.';
            }
        }

        if (parameters.length > 0) operation.parameters = parameters;
        return operation;
    }

    #locationOf(parameter: MethodParameter): OpenAPIParameter['in'] | null {
        if (MethodParameterType.QUERY.equals(parameter.type)) return 'query';
        if (MethodParameterType.PATH.equals(parameter.type)) return 'path';
        if (MethodParameterType.HEADER.equals(parameter.type)) return 'header';
        if (MethodParameterType.COOKIE.equals(parameter.type)) return 'cookie';
        // Whole-source binding into query/cookie — represented at the bound
        // parameter's location with the zod schema when available.
        if (MethodParameterType.data('query').equals(parameter.type)) return 'query';
        if (MethodParameterType.data('cookie').equals(parameter.type)) return 'cookie';
        return null;
    }

    #parameterOf(
        parameter: MethodParameter,
        location: OpenAPIParameter['in'],
        components: SchemaComponents,
        operationId: string,
        siteOf: (location: string) => SchemaProjectionSite
    ): OpenAPIParameter {
        const name = parameter.name === '' ? parameter.parameterName : parameter.name;
        return {
            name,
            in: location,
            required: location === 'path' ? true : parameter.required,
            schema: this.#schemaOf(
                parameter,
                components,
                `${operationId}-${location}-${name}`,
                siteOf(`${location} parameter '${name}' schema (parameters[name='${name}'].schema)`)
            ),
        };
    }

    #schemaOf(
        parameter: MethodParameter,
        components: SchemaComponents,
        hint: string,
        site: SchemaProjectionSite
    ): OpenAPISchemaObject {
        // Request-side conversion: parameters, bodies, and multipart parts
        // describe what a client may send, so the schema's input type governs
        // (defaults and coerced values are not `required` in the document).
        if (parameter.schema !== undefined) return components.embed(parameter.schema, hint, site, 'input');
        const schema = typeSchemaOf(parameter);
        if (parameter.defaultValue !== null && schema.default === undefined) {
            schema.default = parameter.defaultValue;
        }
        return schema;
    }

    #addMultipartPart(
        operation: OpenAPIOperation,
        parameter: MethodParameter,
        components: SchemaComponents,
        operationId: string,
        siteOf: (location: string) => SchemaProjectionSite
    ): void {
        const body = (operation.requestBody ??= { required: parameter.required, content: {} });
        body.required ||= parameter.required;
        const media = (body.content['multipart/form-data'] ??= { schema: { type: 'object', properties: {} } });
        const schema = media.schema as OpenAPISchemaObject;
        const properties = ((schema.properties as Record<string, OpenAPISchemaObject>) ??= {});
        properties[parameter.name] = MethodParameterType.MULTIPART_FILE.equals(parameter.type)
            ? { type: 'string', format: 'binary' }
            : this.#schemaOf(
                  parameter,
                  components,
                  `${operationId}-part-${parameter.name}`,
                  siteOf(
                      `multipart part '${parameter.name}' schema (requestBody.content['multipart/form-data'].schema.properties['${parameter.name}'])`
                  )
              );
        if (parameter.required) {
            const required = ((schema.required as string[] | undefined) ??= []);
            required.push(parameter.name);
        }
    }
}

export * from './spec-types.js';
