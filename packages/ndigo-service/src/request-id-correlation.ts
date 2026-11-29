/**
 * Interface for request-ID correlation across service calls.
 *
 * @example
 * ```ts
 * const correlation: RequestIdCorrelation = new CryptoRequestIdCorrelation();
 * correlation.generate(); // UUID
 * ```
 */
export interface RequestIdCorrelation {
    /**
     * Generates a new unique request ID.
     *
     * @returns A unique request ID.
     */
    generateRequestId(): string;
    /**
     * Returns the current correlation ID.
     *
     * @returns The current correlation ID.
     */
    getCorrelationId(): string;
    /**
     * Sets the current correlation ID.
     *
     * @param id - The correlation ID to set.
     */
    setCorrelationId(id: string): void;
}

/**
 * Request-ID correlation implementation using crypto.randomUUID().
 *
 * @example
 * ```ts
 * import { CryptoRequestIdCorrelation } from '@ndigo/service';
 *
 * const correlation = new CryptoRequestIdCorrelation();
 * correlation.setCorrelationId('req-42');
 *
 * console.log(correlation.getCorrelationId()); // 'req-42'
 * console.log(correlation.generateRequestId().length); // 36
 * ```
 */
export class CryptoRequestIdCorrelation implements RequestIdCorrelation {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "CryptoRequestIdCorrelation".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object CryptoRequestIdCorrelation]"
     */
    get [Symbol.toStringTag](): string {
        return 'CryptoRequestIdCorrelation';
    }

    #correlationId: string | null = null;

    /**
     * Generates a new unique request ID using crypto.randomUUID().
     *
     * @returns A unique request ID.
     */
    generateRequestId(): string {
        return crypto.randomUUID();
    }

    /**
     * Returns the current correlation ID.
     *
     * @returns The current correlation ID, or a new one if none is set.
     */
    getCorrelationId(): string {
        if (!this.#correlationId) {
            this.#correlationId = this.generateRequestId();
        }
        return this.#correlationId;
    }

    /**
     * Sets the current correlation ID.
     *
     * @param id - The correlation ID to set.
     */
    setCorrelationId(id: string): void {
        this.#correlationId = id;
    }
}
