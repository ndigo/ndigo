/**
 * Startup diagnostics for declarations that no rule can serve.
 *
 * An annotation is inert by design — it declares a value and hands execution
 * to a rule. When a class declares annotations and nothing claims them, the
 * methods run unadvised and the omission is invisible until someone notices
 * missing traces. This diagnostic names it once per class, at weave time.
 */
import { isAdvisedAnnotationKey, metadataOf } from '@ndigo/core';

/**
 * Classes already reported. A class can be instantiated many times; the
 * diagnosis is a property of the declaration, not of any one instance.
 */
const REPORTED = new WeakSet<Function>();

/**
 * The annotation key a member-scoped metadata key was written under, and the
 * member it names. The grammar is `<namespace>:<name>[:<member>]`, so the
 * base is everything before the last colon.
 *
 * @param metadataKey - The member-scoped metadata key.
 * @returns The `[baseKey, member]` pair.
 */
function splitMemberKey(metadataKey: string): [string, string] {
    const lastColon = metadataKey.lastIndexOf(':');
    return [metadataKey.slice(0, lastColon), metadataKey.slice(lastColon + 1)];
}

/**
 * The member-scoped keys a class declares, walking the class hierarchy so
 * inherited declarations appear. Deduplicated; own declarations first.
 *
 * Metadata keys use `<namespace>:<name>[:<member>]`. A two-segment key is a
 * class-level declaration; three or more segments name a member. Values that
 * are not strings are ignored — the grammar belongs to the declaring
 * package, and this scan must never throw on unusual keys.
 *
 * @param targetType - The declaring class, or an instance of it.
 * @returns The member-scoped metadata keys.
 *
 * @example
 * ```ts
 * annotatedMembers();
 * ```
 */
export function annotatedMembers(targetType: unknown): readonly string[] {
    const keys = new Set<string>();

    let carrier: unknown =
        typeof targetType === 'function'
            ? targetType
            : (targetType as { constructor?: unknown } | undefined)?.constructor;
    while (carrier !== null && carrier !== undefined) {
        for (const key of Object.keys(metadataOf(carrier))) {
            keys.add(key);
        }
        carrier = Object.getPrototypeOf(carrier);
    }

    return [...keys].filter((key) => {
        const segments = key.split(':');
        return segments.length >= 3 && segments.every((segment) => segment.length > 0);
    });
}

/**
 * Whether this class was already reported, marking it when it was not.
 *
 * @param targetType - The declaring class.
 * @returns `true` on the first call for a class, `false` afterwards.
 */
function claimReport(targetType: Function): boolean {
    if (REPORTED.has(targetType)) {
        return false;
    }
    REPORTED.add(targetType);
    return true;
}

/**
 * Builds the warning for a class whose annotated methods nothing advises, or
 * `undefined` when there is nothing to report.
 *
 * Returns `undefined` once the class has been reported, and when the class
 * declares no member annotations.
 *
 * @param targetType - The declaring class.
 * @param entryName - The container entry name, used to name the entry.
 * @returns The warning message, or `undefined`.
 *
 * @example
 * ```ts
 * const warning = unadvisedAnnotationWarning(OrderService, 'orders');
 * if (warning !== undefined) logger.warn(warning);
 * ```
 */
export function unadvisedAnnotationWarning(targetType: Function, entryName: string): string | undefined {
    // Only annotations a rule is expected to claim count — routes, config
    // properties, guards, and scanner metadata declare member-scoped keys
    // nothing advises by design (isAdvisedAnnotationKey).
    const members = [
        ...new Set(
            annotatedMembers(targetType)
                .filter((key) => isAdvisedAnnotationKey(splitMemberKey(key)[0]))
                .map((key) => splitMemberKey(key)[1])
        ),
    ].sort();
    if (members.length === 0 || !claimReport(targetType)) {
        return undefined;
    }

    return (
        `entry '${entryName}' declares annotations on ${members.map((member) => `'${member}'`).join(', ')} ` +
        `but no registered rule advises them — those methods run unadvised. ` +
        `Register a rule for the annotation, or remove it.`
    );
}
