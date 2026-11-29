/**
 * The mutable half of the advised marker: the sticky registry of keys that
 * declared `{ advised: false }`.
 *
 * Internal file — the public surface (`AnnotationOptions`,
 * `isAdvisedAnnotationKey`) lives in `annotation-registry.ts` and reads the
 * set exported here, so the published reference documents only what the
 * package barrel re-exports. The factory layer (`annotation.ts`) is the only
 * writer.
 */

/** The keys declared with `{ advised: false }`. */
export const NON_ADVISED = new Set<string>();

/**
 * Marks a key as not advice-claiming. Idempotent and sticky — a later
 * default-advised declaration of the same key cannot re-arm the diagnostic.
 *
 * @param key - The annotation's base key (`"<namespace>:<name>"`).
 */
export function registerUnadvisedAnnotationKey(key: string): void {
    NON_ADVISED.add(key);
}
