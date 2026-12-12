/**
 * RFC 6901 JSON-pointer read and write helpers for capability planning.
 *
 * Kept apart from `apply.ts` (which owns plan/apply/rollback) so the pointer
 * traversal has one home and can be reasoned about on its own.
 */

/** The outcome of reading a pointer out of a document. */
export interface PointerRead {
    readonly exists: boolean;
    readonly value?: unknown;
    /** The first non-object parent, when the pointer cannot be traversed. */
    readonly blockedAt?: string;
}

/**
 * Splits an RFC 6901 pointer into unescaped segments.
 *
 * @param pointer - The pointer string (e.g. `/database/url`).
 * @returns The unescaped segments.
 */
export function pointerSegments(pointer: string): string[] {
    return pointer
        .split('/')
        .slice(1)
        .map((segment) => segment.replace(/~1/gu, '/').replace(/~0/gu, '~'));
}

/**
 * Reads the value a pointer addresses, reporting whether it exists and where
 * traversal was blocked by a non-object parent.
 *
 * @param root - The document to read.
 * @param segments - The unescaped pointer segments.
 * @returns The read result.
 */
export function readPointer(root: unknown, segments: readonly string[]): PointerRead {
    let current: unknown = root;
    for (const [index, segment] of segments.entries()) {
        if (typeof current !== 'object' || current === null || Array.isArray(current)) {
            return { exists: false, blockedAt: segments.slice(0, index).join('/') };
        }
        const record = current as Record<string, unknown>;
        if (!Object.hasOwn(record, segment)) return { exists: false };
        current = record[segment];
    }
    return { exists: true, value: current };
}

/**
 * Writes `value` at a pointer, creating intermediate objects.
 *
 * @param root - The document to write into.
 * @param segments - The unescaped pointer segments.
 * @param value - The value to store.
 * @throws When a parent segment exists but is not an object, or the pointer
 *   is empty (the root cannot be replaced).
 */
export function setPointer(root: Record<string, unknown>, segments: readonly string[], value: unknown): void {
    let current = root;
    for (const segment of segments.slice(0, -1)) {
        const next = current[segment];
        if (next === undefined) {
            const created: Record<string, unknown> = {};
            current[segment] = created;
            current = created;
        } else if (typeof next === 'object' && next !== null && !Array.isArray(next)) {
            current = next as Record<string, unknown>;
        } else {
            throw new Error(`cannot set ${segments.join('/')}: ${segment} is not an object`);
        }
    }
    const last = segments.at(-1);
    if (last === undefined) throw new Error('cannot set the JSON root');
    current[last] = value;
}
