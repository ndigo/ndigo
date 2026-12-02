/**
 * Error message extraction utilities.
 */

/** The standard brand check, when the engine provides it. */
const errorIsError = (Error as ErrorConstructor & { isError?: (value: unknown) => boolean }).isError;

/**
 * Whether a thrown value is an `Error` object.
 *
 * Prefers the standard `Error.isError` brand check (cross-realm safe — a
 * worker, VM, or structured-clone error is recognised) and falls back to
 * `instanceof` on engines that predate it. Use this instead of
 * `value instanceof Error` at boundaries where the value may cross a realm.
 *
 * @param value - The value to test.
 * @returns Whether the value is an `Error`.
 *
 * @example
 * ```ts
 * try {
 *     riskyOperation();
 * } catch (error) {
 *     if (isError(error)) logger.error(error.stack ?? error.message);
 * }
 * ```
 */
export function isError(value: unknown): value is Error {
    return errorIsError === undefined ? value instanceof Error : errorIsError(value);
}

/**
 * Extracts a human-readable message from an unknown thrown value.
 *
 * `Error` instances (and subclasses) contribute their `message`; every other
 * value is coerced with `String(...)`, so catch sites never hand-inline the
 * `error instanceof Error ? error.message : String(error)` guard.
 *
 * @param error - The unknown thrown value.
 * @returns The error message as a string.
 *
 * @example
 * ```ts
 * try {
 *     riskyOperation();
 * } catch (error) {
 *     logger.error(getErrorMessage(error));
 * }
 * ```
 */
export function getErrorMessage(error: unknown): string {
    return isError(error) ? error.message : String(error);
}

/**
 * Joins an error and its `cause` chain into one readable line.
 *
 * Boot and startup wrappers preserve the underlying failure as `cause`; logging
 * only {@link getErrorMessage} hides it. This walks the chain (including
 * non-`Error` causes) and joins the messages with `: `, stopping on a cycle so
 * a self-referential cause can never hang a catch block.
 *
 * @param error - The unknown thrown value.
 * @returns The chain messages, outermost first.
 *
 * @example
 * ```ts
 * try {
 *     await start();
 * } catch (error) {
 *     logger.error(`failed to start: ${getErrorChain(error)}`);
 * }
 * ```
 */
export function getErrorChain(error: unknown): string {
    const messages: string[] = [];
    const seen = new Set<unknown>();
    let current: unknown = error;

    do {
        if (seen.has(current)) {
            break;
        }
        seen.add(current);
        messages.push(getErrorMessage(current));
        current = isError(current) ? current.cause : undefined;
    } while (current !== undefined && current !== null);

    return messages.join(': ');
}

/**
 * Normalizes an unknown thrown value into an `Error` instance.
 *
 * `Error` instances (and subclasses) are returned unchanged; every other
 * value is wrapped in a new `Error` whose message is the coerced string. Use
 * this at telemetry/span boundaries and `cause`-preserving sites so a
 * non-`Error` throw never reaches an API that expects an `Error`.
 *
 * @param error - The unknown thrown value.
 * @returns An `Error` instance.
 *
 * @example
 * ```ts
 * try {
 *     await riskyOperation();
 * } catch (error) {
 *     throw toError(error);
 * }
 * ```
 */
export function toError(error: unknown): Error {
    return isError(error) ? error : new Error(String(error));
}
