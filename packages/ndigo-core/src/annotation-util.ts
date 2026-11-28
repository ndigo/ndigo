/**
 * Decorator-authoring helpers: target guards, metadata accumulation, and
 * method discoverability. The shared patterns behind the annotation
 * primitives — a decorator body should compose these instead of hand-rolling
 * the write, the guard, or the prototype walk.
 */

const { defineProperty, getOwnPropertyDescriptor, getPrototypeOf } = Reflect;

/**
 * The default guard error: decorators reject a misapplied target with
 * `TypeError`, matching the annotation primitives.
 *
 * @param message - The error message.
 * @returns The error to throw.
 */
function typeError(message: string): Error {
    return new TypeError(message);
}

/**
 * Rejects a decorator applied to a target kind it does not support.
 *
 * The message matches the annotation primitives' shape, so a converted
 * decorator reports exactly what it reported when hand-rolled:
 * `@name can only be applied to a class or method — received 'accessor'.`
 *
 * @param context - The decorator context whose `kind` is checked.
 * @param kinds - The supported kinds (`'class'`, `'method'`, `'field'`, ...).
 * @param name - The decorator's unqualified name, used in the message.
 * @param createError - The error factory; `TypeError` unless a package
 *   contract requires its own class.
 * @throws When `context.kind` is not in `kinds`.
 *
 * @example
 * ```ts
 * assertDecoratorTarget(context, ['class', 'method'], 'authorized');
 * ```
 */
export function assertDecoratorTarget(
    context: { kind: string },
    kinds: readonly string[],
    name: string,
    createError: (message: string) => Error = typeError
): void {
    if (kinds.includes(context.kind)) {
        return;
    }
    // The primitives' message shape: `a class or method`, no repeated article.
    const [first, ...rest] = kinds;
    const expected = rest.length > 0 ? `a ${first} or ${rest.join(' or ')}` : `a ${first}`;
    throw createError(`@${name} can only be applied to ${expected} — received '${context.kind}'.`);
}

/**
 * Appends a value to an array-valued metadata key, copy-on-write.
 *
 * The copy is the point: the previous array is never mutated, so a subclass
 * whose metadata record inherits the key keeps the parent's array intact.
 * Returns the new array for callers that also store it elsewhere.
 *
 * @typeParam T - The element type.
 * @param metadata - The metadata record to write into (`context.metadata`).
 * @param key - The metadata key holding the array.
 * @param value - The value to append.
 * @returns The new array, stored under `key`.
 *
 * @example
 * ```ts
 * export function column(options?: ColumnOptions) {
 *     return function (_value: undefined, context: ClassFieldDecoratorContext) {
 *         appendMetadata(context.metadata, 'orm:columns', { fieldName: String(context.name) });
 *     };
 * }
 * ```
 */
export function appendMetadata<T>(metadata: Record<string, unknown>, key: string, value: T): T[] {
    const existing = (metadata[key] as readonly T[] | undefined) ?? [];
    const next = [...existing, value];
    metadata[key] = next;
    return next;
}

/**
 * Prepends a value to an array-valued metadata key, copy-on-write.
 *
 * For declarations where the last annotation wins at read time —
 * `@propertySource` layers are read first-to-last, so each new source goes in
 * front.
 *
 * @typeParam T - The element type.
 * @param metadata - The metadata record to write into (`context.metadata`).
 * @param key - The metadata key holding the array.
 * @param value - The value to prepend.
 * @returns The new array, stored under `key`.
 *
 * @example
 * ```ts
 * prependMetadata(context.metadata, 'config:propertySource', ps);
 * ```
 */
export function prependMetadata<T>(metadata: Record<string, unknown>, key: string, value: T): T[] {
    const existing = (metadata[key] as readonly T[] | undefined) ?? [];
    const next = [value, ...existing];
    metadata[key] = next;
    return next;
}

/**
 * Writes a single metadata value into a record — the single-value sibling of
 * {@link appendMetadata}.
 *
 * The one legitimate use is a **cross-kind fact**: a class-level key whose
 * value can only be captured from a member decorator's context (the ORM's
 * `@primaryColumn` records which field is primary). The decorator authors the
 * value; the helper performs the write, so every metadata write lives in core.
 *
 * @typeParam T - The value type.
 * @param metadata - The metadata record to write into (`context.metadata`).
 * @param key - The metadata key.
 * @param value - The value to store.
 *
 * @example
 * ```ts
 * writeMetadata(context.metadata, primarySpec.key, String(context.name));
 * ```
 */
export function writeMetadata<T>(metadata: Record<string, unknown>, key: string, value: T): void {
    metadata[key] = value;
}

/**
 * Makes a decorated method enumerable on the prototype level where it is
 * actually declared.
 *
 * Discovery loops scan prototype levels with `Object.keys`, which reports own
 * enumerable properties only. A base-class-declared method's descriptor lives
 * on the base prototype, not on the instance's immediate prototype, so a
 * one-level lookup silently no-ops for subclassed handlers. Walk the chain
 * and upgrade enumerability where the descriptor is found.
 *
 * @param instance - The decorated instance the method initializer runs on.
 * @param method - The decorated method name.
 *
 * @example
 * ```ts
 * context.addInitializer(function (this: unknown) {
 *     makeMethodDiscoverable(this as object, context.name);
 * });
 * ```
 */
export function makeMethodDiscoverable(instance: object, method: PropertyKey): void {
    let owner: object | null = instance;
    while (owner !== null) {
        const descriptor = getOwnPropertyDescriptor(owner, method);
        if (descriptor) {
            if (!descriptor.enumerable) {
                defineProperty(owner, method, {
                    ...descriptor,
                    enumerable: true,
                });
            }
            return;
        }
        owner = getPrototypeOf(owner) as object | null;
    }
}
