/**
 * Isomorphic logging core for Ndigo: logger abstraction, factory, and
 * severity mappings. Depends only on the OpenTelemetry API packages so that
 * low-level framework code can log without pulling in the telemetry stack.
 *
 * @example
 * ```ts
 * import { getLogger, levelToSeverityText } from '@ndigo/log';
 *
 * const logger = getLogger('checkout');
 *
 * logger.info('order placed', { orderId: 'ord_123' });
 * logger.warn('slow payment provider', { latencyMs: 2400 });
 *
 * console.log(levelToSeverityText('warn')); // 'WARN'
 * ```
 */
export * from './logger/index.js';
export * from './severity/index.js';
