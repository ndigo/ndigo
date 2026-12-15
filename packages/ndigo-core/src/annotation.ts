/**
 * Metadata-only annotation primitives shared by every declaration layer.
 *
 * An annotation writes a value into the class's TC39 `Symbol.metadata` record
 * and returns the target unchanged. It has no execution effect of its own:
 * a reader — an advisor, a scheduler scan, an ORM manager — decides what the
 * value means. The namespace segment of the key names the declaring concern,
 * never the package that consumes it.
 *
 * The factories return **different decorator types** — a method decorator must
 * return the method it received, a class decorator returns nothing, a field
 * decorator cannot carry a class or method context — so each target kind has
 * its own factory. Modelling them as one union instead makes the decorator
 * unresolvable: TypeScript intersects the two context types into `never` and
 * rejects `@decorator` at every use site.
 *
 * Every factory returns an **annotation handle**: the decorator factory plus
 * the read/write surface (`of`, `has`, `define`, `delete`, `members`) readers
 * use, so one object carries the whole declaration contract.
 */
import '@tsmetadata/polyfill';
import { registerUnadvisedAnnotationKey } from './_annotation-registry.js';
import { type AnnotationOptions } from './annotation-registry.js';
import { assertDecoratorTarget } from './annotation-util.js';
import { ensureSymbolMetadata, metadataOf, metadataMembers } from './metadata.js';

/**
 * The reader-facing half of an annotation handle: the metadata key and the
 * unqualified name. `annotationOf` and every matcher accept this shape, so a
 * reader never cares which kind of member the declaration came from.
 *
 * @typeParam T - The annotation value type.
 *
 * @example
 * ```ts
 * const key: AnnotationKey<'orders'> = { key: 'orders:audited', name: 'audited' };
 * ```
 */
export interface AnnotationKey<T> {
    /** Namespace-stable metadata key (`"<namespace>:<name>"`). */
    readonly key: string;
    /** The unqualified annotation name (the segment after the namespace). */
    readonly name: string;
    /**
     * The annotation value type. Present for readers; never read at runtime.
     */
    readonly valueType?: T;
}

/**
 * The read/write surface every annotation handle carries, on top of the key
 * identity. Reads walk the class hierarchy; writes are imperative and go
 * through {@link ensureSymbolMetadata}, so they create the record when the
 * class has none.
 *
 * @typeParam T - The annotation value type.
 *
 * @example
 * ```ts
 * const audited = methodAnnotation<{ action: string }>('orders:audited');
 *
 * audited.has(OrderService, 'submit'); // true
 * audited.of(OrderService, 'submit'); // { action: 'order.submit' }
 * audited.members(OrderService); // ['submit']
 * ```
 */
export interface AnnotationHandle<T> extends AnnotationKey<T> {
    /**
     * Reads the annotation value from a class or instance, walking the class
     * hierarchy so inherited declarations resolve (nearest declaration wins).
     *
     * @param target - Class constructor or instance.
     * @param member - The member to look up; omit for a class-level annotation.
     * @returns The annotation value, or `undefined` when the declaration carries none.
     */
    of(target: unknown, member?: PropertyKey): T | undefined;

    /**
     * Whether the class, an instance, or one of their ancestors carries the
     * annotation.
     *
     * @param target - Class constructor or instance.
     * @param member - The member to look up; omit for a class-level annotation.
     * @returns `true` when a value is present.
     */
    has(target: unknown, member?: PropertyKey): boolean;

    /**
     * Writes the value imperatively — the runtime twin of the decorator.
     * Creates the metadata record when the class has none.
     *
     * @param target - Class constructor or instance.
     * @param value - The value to record.
     * @param member - The member to write; omit for a class-level annotation.
     */
    define(target: unknown, value: T, member?: PropertyKey): void;

    /**
     * Removes the declaration from the nearest class in the hierarchy that
     * carries it as an own key.
     *
     * @param target - Class constructor or instance.
     * @param member - The member to clear; omit for a class-level annotation.
     * @returns `true` when a declaration was removed.
     */
    delete(target: unknown, member?: PropertyKey): boolean;

    /**
     * Every member name carrying the annotation, walking the class hierarchy.
     * Member names are the metadata key's trailing segment; symbol members
     * appear in their stringified form. Order is nearest declaration first,
     * matching how `for...in` discovery reports methods.
     *
     * @param target - Class constructor or instance.
     * @returns The member names, deduplicated across the hierarchy.
     */
    members(target: unknown): readonly string[];
}

/**
 * A decorator that records a value on a method and returns it unchanged.
 *
 * @example
 * ```ts
 * const audited = methodAnnotation<{ action: string }>('orders:audited');
 * class OrderService {
 *     @audited({ action: 'order.submit' })
 *     submit(): void {}
 * }
 * ```
 */
export type MethodAnnotationDecorator = <M extends Function>(target: M, context: ClassMethodDecoratorContext) => M;

/**
 * A decorator that records a value on a class and changes nothing.
 *
 * @example
 * ```ts
 * const audited = classAnnotation<{ action: string }>('orders:audited');
 * @audited({ action: 'order.submit' })
 * class OrderService {}
 * ```
 */
export type ClassAnnotationDecorator = (target: unknown, context: ClassDecoratorContext) => void;

/**
 * A decorator that records a value on a class field and changes nothing. The
 * field's initializer is untouched — an annotation never replaces the member.
 *
 * @example
 * ```ts
 * const bound = fieldAnnotation<string>('config:property');
 * class AppConfig {
 *     @bound('server.port')
 *     port = 8080;
 * }
 * ```
 */
export type FieldAnnotationDecorator = (target: undefined, context: ClassFieldDecoratorContext) => void;

/**
 * A decorator that records a value on a class **or** a method and changes
 * nothing: the class form writes the bare key, the method form writes
 * `key:member`.
 *
 * @example
 * ```ts
 * const flagged = dualAnnotation<string>('flags:feature');
 * @flagged('checkout')
 * class Checkout {}
 * ```
 */
export type DualAnnotationDecorator = (
    target: unknown,
    context: ClassDecoratorContext | ClassMethodDecoratorContext
) => void;

/**
 * An annotation handle whose decorator applies to methods.
 *
 * @typeParam T - The annotation value type.
 *
 * @example
 * ```ts
 * const audited = methodAnnotation<{ action: string }>('orders:audited');
 * // audited(action) returns the method decorator that records the annotation
 * ```
 */
export interface MethodAnnotationKey<T> extends AnnotationHandle<T> {
    /**
     * The annotation decorator factory: writes the value and returns the
     * method unchanged.
     */
    (value: T): MethodAnnotationDecorator;
}

/**
 * An annotation handle whose decorator applies to classes.
 *
 * @typeParam T - The annotation value type.
 *
 * @example
 * ```ts
 * const audited = classAnnotation<{ action: string }>('orders:audited');
 * // audited(action) returns the class decorator that records the annotation
 * ```
 */
export interface ClassAnnotationKey<T> extends AnnotationHandle<T> {
    /**
     * The annotation decorator factory: writes the value and leaves the class
     * unchanged.
     */
    (value: T): ClassAnnotationDecorator;
}

/**
 * An annotation handle whose decorator applies to class fields.
 *
 * @typeParam T - The annotation value type.
 *
 * @example
 * ```ts
 * const bound = fieldAnnotation<string>('config:property');
 * // bound(path) returns the field decorator that records the annotation
 * ```
 */
export interface FieldAnnotationKey<T> extends AnnotationHandle<T> {
    /**
     * The annotation decorator factory: writes the value and leaves the field
     * unchanged.
     */
    (value: T): FieldAnnotationDecorator;
}

/**
 * An annotation handle whose decorator applies to a class **or** a method.
 *
 * @typeParam T - The annotation value type.
 *
 * @example
 * ```ts
 * const flagged = dualAnnotation<string>('flags:feature');
 * // flagged('checkout') returns a decorator valid on classes and methods
 * ```
 */
export interface DualAnnotationKey<T> extends AnnotationHandle<T> {
    /**
     * The annotation decorator factory: writes the value under the class key
     * or the member key, depending on the target kind.
     */
    (value: T): DualAnnotationDecorator;
}

/**
 * The method half of a handle: everything but the key identity. Internal —
 * {@link createAnnotationKey} attaches these to the decorator factory.
 */
type HandleMethods<T> = Pick<AnnotationHandle<T>, 'of' | 'has' | 'define' | 'delete' | 'members'>;

/**
 * Splits and validates a qualified annotation name.
 *
 * @param name - The `<namespace>:<name>` annotation key.
 * @returns The namespace and unqualified name.
 */
function parseAnnotationKey(name: string): { namespace: string; name: string } {
    if (typeof name !== 'string') {
        throw new TypeError('An annotation name must be a string.');
    }

    const segments = name.split(':');
    if (segments.length !== 2 || segments[0].length === 0 || segments[1].length === 0) {
        throw new TypeError(`Annotation name '${name}' must be '<namespace>:<name>' — for example 'resilience:retry'.`);
    }

    return { namespace: segments[0], name: segments[1] };
}

/**
 * The object a decorator context or an instance resolves to for metadata
 * lookups: the constructor itself — a class, or any prototype-like carrier
 * holding `Symbol.metadata`.
 *
 * @param target - A class constructor, a constructor-like object, or an instance.
 * @returns The carrier to read `Symbol.metadata` from.
 */
function carrierOf(target: unknown): unknown {
    return typeof target === 'function' ? target : (target as { constructor?: unknown } | undefined)?.constructor;
}

/**
 * Whether a metadata carrier can still carry a record — a class, a
 * constructor-like object, or anything with a prototype left to walk.
 */
function isCarrier(carrier: unknown): boolean {
    return carrier !== null && carrier !== undefined;
}

/**
 * The metadata key an annotation value is stored under: the bare key for a
 * class-level declaration, `key:member` for a member declaration.
 *
 * @param key - The qualified annotation key.
 * @param member - The member, or `undefined` for a class-level declaration.
 */
function metadataKeyOf(key: string, member?: PropertyKey): string {
    return member === undefined ? key : `${key}:${String(member)}`;
}

/**
 * Reads one metadata key off a target's class hierarchy (nearest declaration
 * wins). The shared walk behind `annotationOf` and every handle's `of`.
 *
 * @typeParam T - The annotation value type.
 * @param target - Class constructor or instance.
 * @param metadataKey - The fully qualified metadata key.
 * @returns The value, or `undefined` when no declaration carries it.
 */
function readAnnotation<T>(target: unknown, metadataKey: string): T | undefined {
    let carrier = carrierOf(target);
    while (isCarrier(carrier)) {
        const metadata = metadataOf(carrier);
        if (metadataKey in metadata) {
            return metadata[metadataKey] as T;
        }
        carrier = Object.getPrototypeOf(carrier);
    }
    return undefined;
}

/**
 * Whether a target's class hierarchy declares a metadata key at all.
 *
 * Presence, not definedness: an annotation whose value is `undefined` is
 * still declared, so this walks the hierarchy with `Object.hasOwn` instead
 * of reading the value.
 *
 * @param target - Class constructor or instance.
 * @param metadataKey - The fully qualified metadata key.
 * @returns `true` when any carrier in the hierarchy owns the key.
 */
function hasAnnotation(target: unknown, metadataKey: string): boolean {
    let carrier = carrierOf(target);
    while (isCarrier(carrier)) {
        if (Object.hasOwn(metadataOf(carrier), metadataKey)) {
            return true;
        }
        carrier = Object.getPrototypeOf(carrier);
    }
    return false;
}

/**
 * Builds the read/write half of a handle for one key. Pure — the same five
 * functions back for every handle, closed over the key.
 *
 * @typeParam T - The annotation value type.
 * @param key - The qualified annotation key.
 * @returns The handle's method implementations.
 */
function handleMethods<T>(key: string): HandleMethods<T> {
    return {
        of: (target: unknown, member?: PropertyKey) => readAnnotation<T>(target, metadataKeyOf(key, member)),

        has: (target: unknown, member?: PropertyKey) => hasAnnotation(target, metadataKeyOf(key, member)),

        define: (target: unknown, value: T, member?: PropertyKey) => {
            ensureSymbolMetadata(target)[metadataKeyOf(key, member)] = value;
        },

        delete: (target: unknown, member?: PropertyKey) => {
            const metadataKey = metadataKeyOf(key, member);
            let carrier = carrierOf(target);
            while (isCarrier(carrier)) {
                const metadata = metadataOf(carrier);
                if (Object.hasOwn(metadata, metadataKey)) {
                    delete metadata[metadataKey];
                    return true;
                }
                carrier = Object.getPrototypeOf(carrier);
            }
            return false;
        },

        members: (target: unknown) => metadataMembers(target, key),
    };
}

/**
 * Attaches the handle's reader properties to its decorator factory.
 *
 * @typeParam T - The annotation value type.
 * @typeParam K - The handle type to present.
 * @param key - The qualified metadata key.
 * @param name - The unqualified annotation name.
 * @param decorate - The decorator factory for the key's scope.
 * @returns The annotation handle.
 */
function createAnnotationKey<T, K extends AnnotationKey<T>>(
    key: string,
    name: string,
    decorate: (value: T) => unknown
): K {
    const methods = handleMethods<T>(key);
    // Functions already expose a read-only `name`; define both handle
    // properties explicitly so the annotation identity survives.
    return Object.defineProperties(decorate, {
        key: { value: key, enumerable: true },
        name: { value: name, enumerable: true },
        of: { value: methods.of },
        has: { value: methods.has },
        define: { value: methods.define },
        delete: { value: methods.delete },
        members: { value: methods.members },
        // Bridging the factory to the handle — the caller supplies the
        // precise result type, which the factory cannot express on its own.
    }) as unknown as K;
}

/**
 * Defines a method annotation.
 *
 * The decorator records the value under `<namespace>:<name>:<method>` and
 * returns the method unchanged. The namespace names the declaring concern —
 * `methodAnnotation('resilience:retry')`, not `methodAnnotation('proxy:retry')`.
 *
 * @typeParam T - The annotation value type.
 * @param name - The qualified annotation key (`"<namespace>:<name>"`).
 * @param options - Declaration options; pass `{ advised: false }` when a
 *   scanner rather than an advice rule consumes the value.
 * @returns The annotation handle.
 *
 * @example
 * ```ts
 * const audited = methodAnnotation<{ action: string }>('orders:audited');
 *
 * class OrderService {
 *     @audited({ action: 'order.submit' })
 *     submit(): void {}
 * }
 * ```
 */
export function methodAnnotation<T>(name: string, options?: AnnotationOptions): MethodAnnotationKey<T> {
    const parsed = parseAnnotationKey(name);
    const key = name;
    if (options?.advised === false) {
        registerUnadvisedAnnotationKey(key);
    }

    return createAnnotationKey<T, MethodAnnotationKey<T>>(key, parsed.name, (value) => {
        return function <M extends Function>(target: M, context: ClassMethodDecoratorContext): M {
            assertDecoratorTarget(context, ['method'], parsed.name);
            context.metadata[`${key}:${String(context.name)}`] = value;
            return target;
        };
    });
}

/**
 * Defines a class annotation.
 *
 * The decorator records the value under `<namespace>:<name>`. A class-level
 * value covers every member of the class when a matcher reads it.
 *
 * @typeParam T - The annotation value type.
 * @param name - The qualified annotation key (`"<namespace>:<name>"`).
 * @param options - Declaration options; pass `{ advised: false }` when a
 *   scanner rather than an advice rule consumes the value.
 * @returns The annotation handle.
 *
 * @example
 * ```ts
 * const audited = classAnnotation<{ action: string }>('orders:audited');
 *
 * @audited({ action: 'order.submit' })
 * class OrderService {}
 * ```
 */
export function classAnnotation<T>(name: string, options?: AnnotationOptions): ClassAnnotationKey<T> {
    const parsed = parseAnnotationKey(name);
    const key = name;
    if (options?.advised === false) {
        registerUnadvisedAnnotationKey(key);
    }

    return createAnnotationKey<T, ClassAnnotationKey<T>>(key, parsed.name, (value) => {
        return function (target: unknown, context: ClassDecoratorContext): void {
            assertDecoratorTarget(context, ['class'], parsed.name);
            context.metadata[key] = value;
        };
    });
}

/**
 * Defines a field annotation.
 *
 * The decorator records the value under `<namespace>:<name>:<field>` and
 * leaves the field — including its initializer — untouched.
 *
 * @typeParam T - The annotation value type.
 * @param name - The qualified annotation key (`"<namespace>:<name>"`).
 * @param options - Declaration options; pass `{ advised: false }` when a
 *   scanner rather than an advice rule consumes the value.
 * @returns The annotation handle.
 *
 * @example
 * ```ts
 * const bound = fieldAnnotation<string>('config:property');
 *
 * class AppConfig {
 *     @bound('server.port')
 *     port = 8080;
 * }
 * ```
 */
export function fieldAnnotation<T>(name: string, options?: AnnotationOptions): FieldAnnotationKey<T> {
    const parsed = parseAnnotationKey(name);
    const key = name;
    if (options?.advised === false) {
        registerUnadvisedAnnotationKey(key);
    }

    return createAnnotationKey<T, FieldAnnotationKey<T>>(key, parsed.name, (value) => {
        return function (target: undefined, context: ClassFieldDecoratorContext): void {
            assertDecoratorTarget(context, ['field'], parsed.name);
            context.metadata[`${key}:${String(context.name)}`] = value;
        };
    });
}

/**
 * Defines an annotation that applies to a class **or** a method: the class
 * form writes the bare key, the method form writes `<namespace>:<name>:<method>`.
 * Use it when one declaration legitimately covers both granularities —
 * `@authenticated` on a controller or on one handler.
 *
 * @typeParam T - The annotation value type.
 * @param name - The qualified annotation key (`"<namespace>:<name>"`).
 * @param options - Declaration options; pass `{ advised: false }` when a
 *   scanner rather than an advice rule consumes the value.
 * @returns The annotation handle.
 *
 * @example
 * ```ts
 * const flagged = dualAnnotation<string>('flags:feature');
 *
 * @flagged('checkout')
 * class Checkout {
 *     @flagged('express')
 *     express(): void {}
 * }
 * ```
 */
export function dualAnnotation<T>(name: string, options?: AnnotationOptions): DualAnnotationKey<T> {
    const parsed = parseAnnotationKey(name);
    const key = name;
    if (options?.advised === false) {
        registerUnadvisedAnnotationKey(key);
    }

    return createAnnotationKey<T, DualAnnotationKey<T>>(key, parsed.name, (value) => {
        return function (target: unknown, context: ClassDecoratorContext | ClassMethodDecoratorContext): void {
            assertDecoratorTarget(context, ['class', 'method'], parsed.name);
            if (context.kind === 'class') {
                context.metadata[key] = value;
                return;
            }
            context.metadata[`${key}:${String(context.name)}`] = value;
        };
    });
}

/**
 * Defines an annotation handle without a decorator factory: the read/write
 * surface for annotations that accumulate values, write more than one key, or
 * are written imperatively by a reader-facing API. Pair it with a thin
 * decorator that calls `define` (or `appendMetadata` for accumulation).
 *
 * @typeParam T - The annotation value type.
 * @param name - The qualified annotation key (`"<namespace>:<name>"`).
 * @param options - Declaration options; pass `{ advised: false }` when a
 *   scanner rather than an advice rule consumes the value.
 * @returns The annotation handle.
 *
 * @example
 * ```ts
 * const sources = annotationHandle<JSONObject[]>('config:propertySource');
 * sources.define(AppConfig, [{ 'server.port': 8080 }]);
 * sources.of(AppConfig); // [{ 'server.port': 8080 }]
 * ```
 */
export function annotationHandle<T>(name: string, options?: AnnotationOptions): AnnotationHandle<T> {
    const parsed = parseAnnotationKey(name);
    if (options?.advised === false) {
        registerUnadvisedAnnotationKey(name);
    }
    return Object.freeze({
        key: name,
        name: parsed.name,
        ...handleMethods<T>(name),
    });
}

/**
 * Reads an annotation value from a class or instance, walking the class
 * hierarchy so inherited declarations resolve (nearest declaration wins).
 *
 * Reading *with* a member is the member read. Reading without one is the
 * class-level read; combining the two — a member value falling back to the
 * class's — is the advice layer's `MethodDescriptor.annotation`, deliberately
 * not done here.
 *
 * @typeParam T - The annotation value type.
 * @param target - Class constructor or instance.
 * @param key - The annotation handle the value was stored under.
 * @param member - The member to look up; omit for a class-level annotation.
 * @returns The annotation value, or `undefined` when the declaration carries
 *   none.
 *
 * @example
 * ```ts
 * const action = annotationOf(OrderService, audited, 'submit');
 * const classWide = annotationOf(OrderService, audited);
 * ```
 */
export function annotationOf<T>(target: unknown, key: AnnotationKey<T>, member?: PropertyKey): T | undefined {
    return readAnnotation<T>(target, metadataKeyOf(key.key, member));
}
