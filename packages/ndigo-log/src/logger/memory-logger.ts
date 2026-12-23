/**
 * Memory-backed logger for tests: entries are captured in-process instead of
 * written to the console or exported.
 */
import type { Exception } from '@opentelemetry/api';
import { SeverityNumber } from '@opentelemetry/api-logs';
import type { Logger, LogAttributes } from './logger.js';

/**
 * One captured log entry: the emitting logger's name, the severity, the
 * message, and whatever was passed alongside.
 *
 * @example
 * ```ts
 * const entry: CapturedLogEntry = { name: 'checkout', severity: 9, message: 'order placed' };
 * ```
 */
export interface CapturedLogEntry {
    /** The logger name that emitted it. */
    readonly name: string;
    /** The entry's severity. */
    readonly severity: SeverityNumber;
    /** The message. */
    readonly message: string;
    /** The attributes passed with the call. */
    readonly attributes?: LogAttributes;
    /** The exception passed with an error call. */
    readonly error?: Exception;
}

/** The process-wide capture buffer the `'memory'` logger writes to. */
const captured: CapturedLogEntry[] = [];

/**
 * The log entries captured so far (oldest first) while the logger type is
 * `'memory'` (`LoggerFactory.setType('memory')`). Global by necessity: the
 * logger factory is global too.
 *
 * @returns A copy of the captured entries.
 *
 * @example
 * ```ts
 * LoggerFactory.setType('memory');
 * getLogger('checkout').info('order placed', { orderId: 'ord_123' });
 *
 * console.log(getCapturedLogEntries()[0]?.attributes); // { orderId: 'ord_123' }
 * ```
 */
export function getCapturedLogEntries(): readonly CapturedLogEntry[] {
    return [...captured];
}

/**
 * Clears the capture buffer (call it between tests).
 *
 * @example
 * ```ts
 * afterEach(() => clearCapturedLogEntries());
 * ```
 */
export function clearCapturedLogEntries(): void {
    captured.length = 0;
}

/**
 * Logger that records entries into the shared capture buffer, honoring a
 * severity threshold like the console logger.
 *
 * @internal Concrete implementation behind the `getLogger` factory.
 */
export class MemoryLogger implements Logger {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * @returns The string "MemoryLogger".
     */
    get [Symbol.toStringTag](): string {
        return 'MemoryLogger';
    }

    #threshold: SeverityNumber;
    readonly #name: string;

    /**
     * @param name - The logger name recorded on each entry.
     * @param threshold - The minimum severity to capture.
     */
    constructor(name: string, threshold: SeverityNumber = SeverityNumber.DEBUG) {
        this.#name = name;
        this.#threshold = threshold;
    }

    get threshold(): SeverityNumber {
        return this.#threshold;
    }

    setThreshold(threshold: SeverityNumber): void {
        this.#threshold = threshold;
    }

    isEnabled(severityNumber: SeverityNumber): boolean {
        return severityNumber >= this.#threshold;
    }

    debug(message: string, attributes?: LogAttributes): void {
        this.#record(SeverityNumber.DEBUG, message, undefined, attributes);
    }

    info(message: string, attributes?: LogAttributes): void {
        this.#record(SeverityNumber.INFO, message, undefined, attributes);
    }

    warn(message: string, attributes?: LogAttributes): void {
        this.#record(SeverityNumber.WARN, message, undefined, attributes);
    }

    error(message: string, error?: Exception, attributes?: LogAttributes): void {
        this.#record(SeverityNumber.ERROR, message, error, attributes);
    }

    #record(severity: SeverityNumber, message: string, error?: Exception, attributes?: LogAttributes): void {
        if (!this.isEnabled(severity)) {
            return;
        }
        captured.push({
            name: this.#name,
            severity,
            message,
            ...(attributes === undefined ? {} : { attributes }),
            ...(error === undefined ? {} : { error }),
        });
    }
}
