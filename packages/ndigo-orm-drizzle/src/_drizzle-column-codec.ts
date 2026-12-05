/**
 * Column value encoding/decoding between entity field values and SQLite cells
 * for the Drizzle entity manager.
 */
import { columnTypeFamily } from '@ndigo/orm';

/**
 * Encodes one JS value for binding, mirroring `decodeColumnValue`. `Date`
 * values store as ISO-8601 text, values of declared `json` columns as
 * JSON text, and everything else passes to the driver unchanged (primitives
 * natively; `Uint8Array`/`ArrayBuffer` as blobs). `undefined` binds as `NULL`.
 *
 * @param type - The declared column type; `undefined` for untyped columns.
 * @param value - The entity field value.
 * @returns The value to bind.
 */
export function encodeColumnValue(type: string | undefined, value: unknown): unknown {
    if (value === undefined) return null;
    if (value instanceof Date) return value.toISOString();
    if (value !== null && typeof value === 'object' && columnTypeFamily(type) === 'json') {
        return JSON.stringify(value);
    }
    return value;
}

/**
 * Decodes one raw SQLite cell to the JS shape declared by `@column({ type })`,
 * mirroring `baseSchemaForType` (`@ndigo/orm`): boolean columns coerce their
 * stored representations (`0`/`1`, `'0'`/`'1'`, `'0.0'`/`'1.0'`, `'true'`/
 * `'false'`) to booleans, json columns parse their text representation back
 * into the stored value, and date-like columns parse ISO text back into a
 * `Date`. Other declared types pass through unchanged — SQLite
 * already returns ints, reals, and text natively. Type matching is
 * whole-word, so `point` is not read as `int`.
 *
 * @param type - The declared column type; `undefined` for untyped columns.
 * @param value - The raw cell value.
 * @returns The decoded value; `null`/`undefined` pass through.
 */
export function decodeColumnValue(type: string | undefined, value: unknown): unknown {
    if (value === null || value === undefined) return value;

    switch (columnTypeFamily(type)) {
        case 'boolean': {
            if (typeof value === 'boolean') return value;
            if (typeof value === 'number') return value !== 0;
            if (typeof value === 'bigint') return value !== 0n;
            if (typeof value === 'string') {
                if (value === 'true') return true;
                if (value === 'false') return false;
                const numeric = Number(value);
                if (!Number.isNaN(numeric)) return numeric !== 0;
            }
            return value;
        }
        case 'json': {
            if (typeof value !== 'string') return value;
            try {
                return JSON.parse(value) as unknown;
            } catch {
                // Non-JSON text in a json column (legacy rows, raw strings)
                // stays readable instead of failing the whole read.
                return value;
            }
        }
        case 'date': {
            if (typeof value !== 'string') return value;
            const parsed = new Date(value);
            // A non-date string in a date-like column stays readable.
            return Number.isNaN(parsed.getTime()) ? value : parsed;
        }
        default:
            return value;
    }
}
