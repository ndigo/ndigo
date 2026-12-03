/**
 * TC39 decorator metadata access helpers.
 */
import '@tsmetadata/polyfill';
/**
 * Reads the TC39 `Symbol.metadata` record for a class or instance.
 *
 * The lookup supports both constructors and values created from them so callers can inspect metadata without
 * caring which form they received.
 *
 * @param target - Class constructor, prototype, or instance.
 * @returns The metadata record, or an empty object when no metadata is present.
 */
type MetadataCarrier = { [Symbol.metadata]?: unknown; constructor?: MetadataCarrier };

/**
 * Reads the TC39 `Symbol.metadata` record a class carries (the carrier set up
 * by `@tsmetadata/polyfill`), accepting either the class or an instance — an
 * instance is unwrapped through its constructor. Targets that never received
 * metadata yield an empty record rather than throwing, so callers can read a
 * missing key without a guard.
 *
 * @param target - A class constructor or instance.
 * @returns The metadata record, or an empty object when none is present.
 *
 * @example
 * ```ts
 * class Foo {}
 * getSymbolMetadata(Foo); // {}
 * ```
 */
// oxlint-disable-next-line typescript/no-explicit-any -- callers return values read from this record as their own typed payloads; `unknown` values would break those returns.
export function getSymbolMetadata(target: unknown): Record<string, any> {
    const carrier = (typeof target === 'function' ? target : target?.constructor) as MetadataCarrier | undefined;
    const meta = carrier?.[Symbol.metadata];

    if (meta) {
        return meta;
    }

    return {};
}

/**
 * Returns the metadata record for a target, creating it on the constructor
 * when the class has none yet.
 *
 * {@link getSymbolMetadata} returns a fresh empty object for an unadorned
 * class, so writing to it would silently discard the write. Imperative
 * writers — `viewMapping.define` and its peers — use this instead.
 *
 * @param target - A class constructor or instance.
 * @returns The class's metadata record, created when absent.
 * @throws When the target has no constructor to attach metadata to.
 *
 * @example
 * ```ts
 * const meta = ensureSymbolMetadata(MyClass);
 * meta['my:key'] = 'value';
 * ```
 */
// oxlint-disable-next-line typescript/no-explicit-any -- same record shape as getSymbolMetadata: callers read values back as their own typed payloads.
export function ensureSymbolMetadata(target: unknown): Record<string, any> {
    const carrier = (typeof target === 'function' ? target : target?.constructor) as
        | (Function & MetadataCarrier)
        | undefined;

    if (typeof carrier !== 'function') {
        throw new TypeError('ensureSymbolMetadata requires a class constructor or an instance of one.');
    }

    return (carrier[Symbol.metadata] ??= {});
}

/**
 * Reads the metadata record a **carrier** holds directly — without the
 * constructor unwrapping {@link getSymbolMetadata} applies. The hierarchy
 * walks already resolved the carrier (constructor, constructor-like object,
 * or class), so re-unwrapping would look up `.constructor` a second time and
 * lose the record on any carrier that is not a real class.
 *
 * @param carrier - A class constructor or constructor-like object.
 * @returns The record it carries, or an empty one.
 *
 * @example
 * ```ts
 * metadataOf(MyClass)['my:key']; // the recorded value
 * ```
 */
export function metadataOf(carrier: unknown): Record<string, unknown> {
    return ((carrier as MetadataCarrier | undefined)?.[Symbol.metadata] as Record<string, unknown> | undefined) ?? {};
}

/**
 * Lists the member names that carry a `<key>:<member>` declaration on a class
 * or instance, walking the class hierarchy so inherited declarations appear —
 * nearest declaration first, deduplicated.
 *
 * The walk is the point: a decorated subclass's metadata record inherits from
 * its base's record, so a single-key read sees base declarations — but
 * `Object.keys` enumerates own keys only, and misses them. This helper walks
 * the constructor chain and merges, which is the scan readers should use.
 *
 * @param target - A class constructor or instance.
 * @param key - The annotation's qualified key (`"<namespace>:<name>"`).
 * @returns The member names carrying the key, deduplicated across the hierarchy.
 *
 * @example
 * ```ts
 * class Base {
 *     @audited({ action: 'run' })
 *     run(): void {}
 * }
 * class Child extends Base {}
 *
 * metadataMembers(Child, 'orders:audited'); // ['run']
 * ```
 */
export function metadataMembers(target: unknown, key: string): readonly string[] {
    const prefix = `${key}:`;
    const names = new Set<string>();

    let carrier: unknown = typeof target === 'function' ? target : (target as MetadataCarrier | undefined)?.constructor;
    while (carrier !== null && carrier !== undefined) {
        for (const metadataKey of Object.keys(metadataOf(carrier))) {
            if (metadataKey.startsWith(prefix)) {
                names.add(metadataKey.slice(prefix.length));
            }
        }
        carrier = Object.getPrototypeOf(carrier);
    }

    return [...names];
}
