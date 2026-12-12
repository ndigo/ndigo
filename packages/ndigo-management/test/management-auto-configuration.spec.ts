/**
 * ManagementAutoConfiguration: process-global fallback metric source teardown.
 */
import { describe, expect, test } from 'vitest';
import { GenericApplicationContext } from '@ndigo/context';
import { getFallbackMetricSnapshotProvider } from '@ndigo/telemetry';
import { ManagementAutoConfiguration } from '../src/management-auto-configuration';

describe('ManagementAutoConfiguration fallback metric source', () => {
    test('is cleared when its context is destroyed', () => {
        const context = new GenericApplicationContext('management-fallback');
        const configuration = new ManagementAutoConfiguration();
        configuration.setApplicationContext(context);

        expect(getFallbackMetricSnapshotProvider()).toBeDefined();

        context.close();

        // Pre-fix the module-global kept the aggregator (and the context)
        // reachable forever, and a second app served the first one's metrics.
        expect(getFallbackMetricSnapshotProvider()).toBeUndefined();
    });
});
