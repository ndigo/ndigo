/**
 * Method parameter types.
 */

import { isString } from '@ndigo/util/types';
import { Serializable, JSONObject, createNull, Equatable } from '@ndigo/core';
import type { z } from 'zod';

const { keys } = Object;
const { defineProperty } = Reflect;

/**
 * Factory function return type - describes a parameter extraction
 *
 * @example
 * ```ts
 * const extractor: ParameterExtractor = { type: MethodParameterType.QUERY, name: 'page', required: false, defaultValue: null };
 * ```
 */
export type ParameterExtractor = {
    type: MethodParameterType;
    name: string;
    required: boolean;
    defaultValue: string | null;
    /** Type-based conversion: \{ source: SourceConstructor, target: TargetConstructor \} */
    convertType?: { source: unknown; target: unknown };
    prefix?: string | null;
    /** Optional post-bind validator/converter (e.g. Zod via `validatedBy`). */
    convert?: (value: unknown) => unknown;
    /**
     * The Zod schema backing {@link ParameterExtractor.convert}, when the
     * extractor was produced by `validatedBy`. Generation-time
     * introspection seam — the OpenAPI generator derives JSON Schema from it;
     * never read by the resolvers (they go through `convert`).
     */
    schema?: z.ZodType<unknown>;
    /** Explicit multipart/form-data client field name, when it differs from the
     *  method-argument name. `fileValue('avatar_url')` sets this so the resolver
     *  reads that part instead of inferring from the argument name. */
    partName?: string;
    /**
     * Human-facing label used by validation-failure messages (the 422
     * `detail`). Set by `validatedQuery(schema, label)` and
     * `validatedBody(schema, label)` for whole-source bindings, whose
     * {@link ParameterExtractor.name} is `''`. Resolution never reads it.
     */
    label?: string | null;
    /** Optional target constructor for whole-source binding: when set, the
     *  bound result is a real instance of the target (not a plain object).
     *  `dataBinderValue(source, Target)` sets this. */
    target?: new () => object;
};

/** Options for creating a parameter extractor with type-based conversion support.
 *
 * @example
 * ```ts
 * const options: ParameterExtractorOptions = { required: true, defaultValue: '10' };
 * ```
 */
export interface ParameterExtractorOptions {
    /** Whether the parameter is required. */
    required?: boolean;
    /** Value used when the parameter is absent. */
    defaultValue?: string;
    /** Type-based converter: specifies source and target types for ConversionService lookup. */
    convertType?: { source: unknown; target: unknown };
}

/**
 * Context handed to a `ParameterValueConverter`: the bound parameter name, the
 * `MethodParameter` it came from, and the route/mapping metadata the value is
 * being bound for.
 *
 * @example
 * ```ts
 * const context: ParameterValueConversionContext = { name: 'id', parameter, route, mapping };
 * ```
 */
export interface ParameterValueConversionContext {
    /** The bound parameter name. */
    name: string;
    /** The method parameter it came from. */
    parameter: MethodParameter;
    /** The route being resolved. */
    route: unknown;
    /** The route mapping. */
    mapping: unknown;
}

/**
 * Converts one raw argument value into the type its `MethodParameter` declares.
 * A converter is chosen per source/target type pair (see
 * `ResolverConverterOption`) and may be async.
 *
 * @example
 * ```ts
 * const converter: ParameterValueConverter = (value) => Number(value);
 * ```
 */
export type ParameterValueConverter = (value: unknown, context: ParameterValueConversionContext) => unknown;

/**
 * Parameter map for `parameters` decorator
 *
 * @example
 * ```ts
 * const map: ParameterMap = { id: pathVariable('id') };
 * ```
 */
export type ParameterMap = Record<string, ParameterExtractor>;

/**
 * Method parameter type enum
 *
 * @example
 * ```ts
 * import { MethodParameterType } from '@ndigo/dispatcher';
 *
 * const type = MethodParameterType.QUERY;
 *
 * console.log(type.toString()); // 'query:value'
 * console.log(type.equals(new MethodParameterType('query:value'))); // true
 * ```
 */
export class MethodParameterType implements Equatable, Serializable {
    /** Cookie parameter type. */
    static COOKIE: MethodParameterType;
    /** Matrix parameter type. */
    static MATRIX: MethodParameterType;
    /** Path-variable parameter type. */
    static PATH: MethodParameterType;
    /** Query parameter type. */
    static QUERY: MethodParameterType;
    /** History-state parameter type. */
    static HISTORY_STATE: MethodParameterType;
    /** Request-session parameter type. */
    static REQUEST_SESSION: MethodParameterType;
    /** Session-storage parameter type. */
    static SESSION_STORAGE: MethodParameterType;
    /** Local-storage parameter type. */
    static LOCAL_STORAGE: MethodParameterType;
    /** Route-attribute parameter type. */
    static ATTRIBUTE: MethodParameterType;
    /** Header parameter type. */
    static HEADER: MethodParameterType;
    /** Body parameter type. */
    static BODY: MethodParameterType;
    /** Route-object parameter type. */
    static ROUTE: MethodParameterType;
    /** Socket-session parameter type. */
    static SOCKET_SESSION: MethodParameterType;
    /** Multipart-file parameter type. */
    static MULTIPART_FILE: MethodParameterType;
    /** Request-part parameter type. */
    static REQUEST_PART: MethodParameterType;

    /**
     * Whole-source data-binding types (`data-{source}:value`, D-3).
     *
     * The source is encoded in the type — `dataBinderValue('body')` produces
     * `data-body:value` — and the instances are cached so type-equality via
     * `Set.has` in the `SOURCES_BY_KIND` membership checks holds.
     *
     * @param source - The data source name (`'query'`, `'body'`, `'cookie'`,
     *   `'session-storage'`, `'local-storage'`).
     * @returns The cached type instance for `data-{source}:value`.
     */
    static data(source: string): MethodParameterType {
        return (dataBindingTypes[source] ??= new MethodParameterType(`data-${source}:value`));
    }

    /**
     * Resolves a serialized type string to its cached instance.
     *
     * @param type - The serialized type string.
     * @returns The matching type, or `null`.
     */
    static fromType(type: string): MethodParameterType | null {
        // data-* types are cached instances, not static fields — resolve them
        // from the source cache so serialized types round-trip.
        if (type.startsWith('data-')) {
            return dataBindingTypes[type.slice('data-'.length, -':value'.length)] ?? null;
        }
        const types = keys(this);
        const length = types.length;

        for (let index = 0; index < length; index++) {
            const key = types[index];
            if (key !== 'fromType') {
                // Skip the static method itself
                const parameterType = MethodParameterType[key as keyof typeof MethodParameterType];
                // Ensure we only work with actual MethodParameterType instances, not methods
                if (parameterType instanceof MethodParameterType && parameterType.type === type) {
                    return parameterType;
                }
            }
        }

        return null;
    }

    /** The serialized type string (e.g. `query:value`). */
    readonly type!: string;

    get [Symbol.toStringTag](): string {
        return `MethodParameterType:${this.type}`;
    }

    constructor(type: string) {
        defineProperty(this, 'type', {
            value: type,
            configurable: true,
            enumerable: false,
            writable: false,
        });
    }

    /**
     * Compares this type with another value by serialized form.
     *
     * @param value - The value to compare.
     * @returns Whether both are the same parameter type.
     */
    equals(value: unknown): boolean {
        return value instanceof MethodParameterType && value.type === this.type;
    }

    /**
     * Serializes the type.
     *
     * @returns The serialized type string.
     */
    toJSON(): string {
        return this.toString();
    }

    /**
     * Returns the serialized type string.
     *
     * @returns The type string.
     */
    toString(): string {
        return this.type;
    }
}

/** Cache of `data-{source}:value` type instances (see {@link MethodParameterType.data}). */
const dataBindingTypes: Record<string, MethodParameterType> = {};

MethodParameterType.COOKIE = new MethodParameterType('cookie:value');
MethodParameterType.MATRIX = new MethodParameterType('matrix:value');
MethodParameterType.PATH = new MethodParameterType('path:variable');
MethodParameterType.QUERY = new MethodParameterType('query:value');
MethodParameterType.HISTORY_STATE = new MethodParameterType('history-state:value');
MethodParameterType.REQUEST_SESSION = new MethodParameterType('request-session:value');
MethodParameterType.SESSION_STORAGE = new MethodParameterType('session-storage:value');
MethodParameterType.LOCAL_STORAGE = new MethodParameterType('local-storage:value');
MethodParameterType.ATTRIBUTE = new MethodParameterType('attribute:value');
MethodParameterType.HEADER = new MethodParameterType('header:value');
MethodParameterType.BODY = new MethodParameterType('body:value');
MethodParameterType.ROUTE = new MethodParameterType('route:value');
MethodParameterType.SOCKET_SESSION = new MethodParameterType('socket-session:value');
MethodParameterType.MULTIPART_FILE = new MethodParameterType('multipart-file:value');
MethodParameterType.REQUEST_PART = new MethodParameterType('request-part:value');

/**
 * Method parameter metadata
 *
 * @example
 * ```ts
 * import { MethodParameter, MethodParameterType } from '@ndigo/dispatcher';
 *
 * const parameter = new MethodParameter(MethodParameterType.QUERY, 'page', true, '1');
 *
 * console.log(parameter.toString()); // 'page'
 * console.log(parameter.required); // true
 * console.log(parameter.defaultValue); // '1'
 * ```
 */
export class MethodParameter implements Serializable {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "MethodParameter".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object MethodParameter]"
     */
    get [Symbol.toStringTag](): string {
        return 'MethodParameter';
    }

    /** The extractor's source name. */
    readonly name!: string;
    /** The parameter type. */
    readonly type!: MethodParameterType;
    /** Whether the parameter is required. */
    readonly required!: boolean;
    /** Value used when the parameter is absent. */
    readonly defaultValue!: string | null;
    /** The type-based conversion pair. */
    readonly convertType!: { source: unknown; target: unknown } | undefined;
    /** Optional source-name prefix. */
    readonly prefix!: string | null;
    /**
     * Optional post-bind validator/converter applied to the resolved value.
     * Set by {@link "zod-validated-by".validatedBy | validatedBy} (Zod-backed).
     */
    readonly convert!: ((value: unknown) => unknown) | undefined;
    /**
     * The Zod schema backing {@link MethodParameter.convert}, when the
     * parameter was validated via `validatedBy`. Generation-time
     * introspection seam for API docs; never used by resolution.
     */
    readonly schema!: z.ZodType<unknown> | undefined;
    /**
     * The `@parameters` map key this parameter was declared under. For HTTP
     * and browser mappings this equals the method-argument name (and usually
     * the extractor name); for socket mappings it is the `session.params`
     * key, which may differ from the extractor's source name (e.g.
     * `via: headerValue('x-via')` → `parameterName: 'via'`,
     * `name: 'x-via'`).
     */
    readonly parameterName!: string;
    /**
     * Optional target constructor for whole-source binding. When set, the
     * bound value is a real instance of the target (see
     * {@link ParameterExtractor.target} / `dataBinderValue(source, Target)`).
     */
    readonly target!: (new () => object) | undefined;

    constructor(
        type: MethodParameterType,
        name: string,
        required: boolean = false,
        defaultValue: string | null = null,
        convertType?: { source: unknown; target: unknown },
        prefix: string | null = null,
        convert?: (value: unknown) => unknown,
        parameterName?: string,
        target?: new () => object,
        schema?: z.ZodType<unknown>
    ) {
        if (!isString(name)) {
            throw new TypeError(`"name" must be a string but was ${name}`);
        }
        this.type = type;
        this.name = name;
        this.required = required;
        this.defaultValue = defaultValue;
        this.convertType = convertType ?? undefined;
        this.prefix = prefix;
        this.convert = convert ?? undefined;
        this.parameterName = parameterName ?? name;
        this.target = target;
        this.schema = schema;
    }

    /**
     * Serializes the parameter metadata.
     *
     * @returns The JSON representation.
     */
    toJSON(): JSONObject {
        const json = createNull();
        json.name = this.name;
        json.type = this.type;
        json.required = this.required;
        json.defaultValue = this.defaultValue;
        json.hasConvertType = this.convertType !== undefined;
        json.prefix = this.prefix;
        return json;
    }

    /**
     * Returns the parameter name.
     *
     * @returns The parameter name.
     */
    toString(): string {
        return this.name;
    }
}

/**
 * The data sources whole-source binding (`dataBinderValue`) can read from,
 * per platform:
 *
 * - browser: `query`, `cookie`, `session-storage`, `local-storage`
 * - node: `body`, `cookie`
 *
 * The source is encoded in the resulting type (`data-{source}:value`), and
 * `SOURCES_BY_KIND` validates source-vs-mapping-kind compatibility at
 * registration time.
 *
 * @example
 * ```ts
 * const source: DataBindingSource = 'body';
 * ```
 */
export type DataBindingSource = 'query' | 'body' | 'cookie' | 'session-storage' | 'local-storage';
