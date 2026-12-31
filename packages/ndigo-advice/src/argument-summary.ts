/**
 * A JSON-safe, redacted argument summary for audit and telemetry.
 *
 * Advice that records *what was called with what* cannot log raw arguments:
 * query and body payloads routinely carry credentials. {@link summarizeArguments}
 * is the one shipped function an interceptor calls to get a summary that is
 * safe to put in a record: redacted keys, truncated strings, no cycles, no
 * JSON.stringify throws.
 */

/**
 * Options for {@link summarizeArguments}.
 *
 * @example
 * ```ts
 * const options: ArgumentSummaryOptions = { maxLength: 200 };
 * ```
 */
export interface ArgumentSummaryOptions {
    /**
     * Property keys whose value is replaced with `'[redacted]'`. Tested
     * case-insensitively against every own property key, substring-style, so
     * `accessToken` matches. Defaults to the shipped secret grammar
     * ({@link defaultRedactedKeys}).
     */
    redactedKeys?: RegExp;
    /** Per-string value cap in characters; truncated strings end with `…`. */
    maxLength?: number;
    /** Maximum object/array traversal depth; deeper levels collapse to `'[max-depth]'`. */
    maxDepth?: number;
}

/**
 * The default redaction grammar: credential-bearing key names, tested
 * case-insensitively as a substring of every own property key.
 */
export const defaultRedactedKeys: RegExp =
    /(password|passwd|secret|token|authorization|credential|api[-_]?key|cookie)/i;

/** Options resolved once per call. */
interface SummaryContext {
    readonly redacted: RegExp;
    readonly maxLength: number;
    readonly maxDepth: number;
}

/** Default string cap, in characters. */
const DEFAULT_MAX_LENGTH = 500;

/** Default traversal depth. */
const DEFAULT_MAX_DEPTH = 4;

/**
 * Summarizes a method-argument list into a JSON-safe array: one entry per
 * argument, in call order, safe for `JSON.stringify` and safe to keep in an
 * audit record.
 *
 * Per value:
 * - primitives pass through (`string` values truncate at `maxLength`;
 *   `NaN`/`Infinity` and `bigint`/`symbol` stringify; `undefined` becomes
 *   `'[undefined]'`);
 * - `Error` becomes `{ name, message }`, `Date` its ISO string;
 * - `Map`/`Set`/`RegExp`/functions become tags (`'[map]'`, `'[set]'`, …);
 * - arrays and objects (plain records and class instances alike — their own
 *   enumerable properties are read) recurse with a cycle guard
 * (`'[circular]'`) and a depth cap (`'[max-depth]'`);
 * - a property key matching `redactedKeys` replaces its value with
 *   `'[redacted]'` before the value is ever summarized — a secret never
 *   reaches the summary, not even truncated.
 *
 * Top-level argument values are not redacted (only property keys match), so
 * redact whole arguments at the call site when a bare string can be a
 * credential.
 *
 * @param values - The argument list to summarize (e.g. `invocation.args`).
 * @param options - Overrides for the redaction grammar, string cap, and depth.
 * @returns The JSON-safe summary, one entry per argument.
 *
 * @example
 * ```ts
 * import { summarizeArguments } from '@ndigo/advice';
 * import type { MethodInterceptor, MethodInvocation } from '@ndigo/advice';
 *
 * const audit = { record: (_entry: { action: string; arguments: unknown }): void => {} };
 * const auditor: MethodInterceptor = {
 *     invoke(invocation: MethodInvocation, next: () => unknown): unknown {
 *         audit.record({
 *             action: 'incident.create',
 *             arguments: summarizeArguments(invocation.args),
 *         });
 *         return next();
 *     },
 * };
 * ```
 */
export function summarizeArguments(values: readonly unknown[], options: ArgumentSummaryOptions = {}): unknown[] {
    const context: SummaryContext = {
        redacted: options.redactedKeys ?? defaultRedactedKeys,
        maxLength: options.maxLength ?? DEFAULT_MAX_LENGTH,
        maxDepth: options.maxDepth ?? DEFAULT_MAX_DEPTH,
    };
    return values.map((value) => summarizeValue(value, context, 0, new Set<object>()));
}

/**
 * Summarizes one value against the call's context.
 *
 * @param value - The value to summarize.
 * @param context - The resolved options.
 * @param depth - The current traversal depth.
 * @param ancestors - The objects on the path being summarized (cycle guard).
 * @returns The JSON-safe summary of `value`.
 */
function summarizeValue(value: unknown, context: SummaryContext, depth: number, ancestors: Set<object>): unknown {
    if (value === undefined) {
        return '[undefined]';
    }
    if (value === null) {
        return null;
    }
    switch (typeof value) {
        case 'string':
            return truncate(value, context.maxLength);
        case 'number':
            return Number.isFinite(value) ? value : String(value);
        case 'boolean':
            return value;
        case 'bigint':
        case 'symbol':
            return String(value);
        case 'function':
            return '[function]';
        default:
            break;
    }
    if (value instanceof Error) {
        return { name: value.name, message: value.message };
    }
    if (value instanceof Date) {
        return value.toISOString();
    }
    if (value instanceof RegExp) {
        return String(value);
    }
    if (value instanceof Map) {
        return '[map]';
    }
    if (value instanceof Set) {
        return '[set]';
    }
    if (ancestors.has(value)) {
        return '[circular]';
    }
    if (depth >= context.maxDepth) {
        return '[max-depth]';
    }
    ancestors.add(value);
    const summarized = Array.isArray(value)
        ? value.map((entry) => summarizeValue(entry, context, depth + 1, ancestors))
        : Object.fromEntries(
              Object.entries(value as Record<string, unknown>).map(([key, entry]) => [
                  key,
                  context.redacted.test(key) ? '[redacted]' : summarizeValue(entry, context, depth + 1, ancestors),
              ])
          );
    ancestors.delete(value);
    return summarized;
}

/**
 * Truncates a string at the cap, marking the cut.
 *
 * @param value - The string to cap.
 * @param maxLength - The cap in characters.
 * @returns The string, `…`-terminated when it was cut.
 */
function truncate(value: string, maxLength: number): string {
    return value.length > maxLength ? `${value.slice(0, maxLength)}…` : value;
}
