/**
 * The `'memory'` logger type captures entries with their fields for tests.
 */
import { afterEach, describe, expect, test } from 'vitest';
import { SeverityNumber } from '@opentelemetry/api-logs';
import { clearCapturedLogEntries, getCapturedLogEntries } from '../src/logger/memory-logger';
import { getLogger, LoggerFactory } from '../src/logger/logger-factory';

describe("LoggerFactory type 'memory'", () => {
    afterEach(() => {
        clearCapturedLogEntries();
        LoggerFactory.setType('console');
    });

    test('captures the fields of a log record', () => {
        LoggerFactory.setType('memory');
        const logger = getLogger('checkout');

        logger.info('order placed', { orderId: 'ord_123' });
        logger.error('payment failed', { name: 'Error', message: 'declined' }, { provider: 'stripe' });
        logger.debug('below the threshold', undefined); // captured too (DEBUG floor)

        const entries = getCapturedLogEntries();
        expect(entries).toHaveLength(3);
        expect(entries[0]).toMatchObject({
            name: 'checkout',
            severity: SeverityNumber.INFO,
            message: 'order placed',
            attributes: { orderId: 'ord_123' },
        });
        expect(entries[1]).toMatchObject({
            severity: SeverityNumber.ERROR,
            error: { name: 'Error', message: 'declined' },
            attributes: { provider: 'stripe' },
        });
    });

    test('clear drops the captured entries', () => {
        LoggerFactory.setType('memory');
        getLogger('spec').warn('slow');

        expect(getCapturedLogEntries()).toHaveLength(1);
        clearCapturedLogEntries();
        expect(getCapturedLogEntries()).toEqual([]);
    });
});
