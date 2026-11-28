/**
 * Which annotations a method-advice rule is expected to claim.
 *
 * Every annotation created through the core factories registers its key
 * here. By default an annotation is advice-claiming: the startup diagnostic
 * in `@ndigo/advice` treats its member declarations as advice-seeking and
 * warns when no registered rule claims them. Declarations whose value a
 * scanner, guard, binder, or interceptor consumes instead declare
 * `{ advised: false }`, so the diagnostic can tell "unadvised" apart from
 * "not advice".
 *
 * The registry is sticky per key: an opt-out wins regardless of declaration
 * order, so a duplicate declaration can only hide a warning, never produce
 * a false one.
 */

/**
 * Options shared by every annotation factory.
 */
export interface AnnotationOptions {
    /**
     * Whether a method-advice rule is expected to claim this annotation.
     * Defaults to `true`; pass `false` when the value is consumed by a
     * scanner, guard, binder, or interceptor and nothing should warn.
     */
    readonly advised?: boolean;
}

/** The keys declared with `{ advised: false }`. */
const NON_ADVISED = new Set<string>();

/**
 * Marks a key as not advice-claiming. Idempotent and sticky — a later
 * default-advised declaration of the same key cannot re-arm the diagnostic.
 *
 * @param key - The annotation's base key (`"<namespace>:<name>"`).
 */
export function registerUnadvisedAnnotationKey(key: string): void {
    NON_ADVISED.add(key);
}

/**
 * Whether a method-advice rule is expected to claim the annotation a key was
 * declared as.
 *
 * @param key - The annotation's base key (`"<namespace>:<name>"`).
 * @returns `false` only when the key was declared `{ advised: false }`.
 *
 * @example
 * ```ts
 * isAdvisedAnnotationKey('orders:audited'); // true — the default
 * ```
 */
export function isAdvisedAnnotationKey(key: string): boolean {
    return !NON_ADVISED.has(key);
}
