/**
 * The declared aware binding: `AsDataSourceAware` carries the `DATA_SOURCE`
 * marker, and the context processor injects the bound data source through
 * `setDataSource` without any hard-coded token in context.
 */
import { describe, expect, test } from 'vitest';
import { GenericApplicationContext, ApplicationContextAwareProcessor } from '@ndigo/context';
import { AsDataSourceAware, type DataSource, type DataSourceAware } from '../src/data-source';
import { DATA_SOURCE } from '../src/context-tokens';

const dataSource = { kind: 'drizzle' } as unknown as DataSource;

describe('data-source aware injection', () => {
    test('the processor injects the bound data source through the declared binding', () => {
        const context = new GenericApplicationContext('orm-aware');
        context.setValue(DATA_SOURCE, dataSource);
        // The mixin stores the injected source on `dataSource`; the exported
        // interface type carries only the setter.
        const service = new (AsDataSourceAware(class {}))() as DataSourceAware & { dataSource: DataSource | null };
        new ApplicationContextAwareProcessor(context).processBeforeInitialization('service', service);
        expect(service.dataSource).toBe(dataSource);
    });

    test('an unbound data source leaves the mixin default in place', () => {
        const context = new GenericApplicationContext('orm-aware-empty');
        const service = new (AsDataSourceAware(class {}))() as DataSourceAware & { dataSource: DataSource | null };
        new ApplicationContextAwareProcessor(context).processBeforeInitialization('service', service);
        expect(service.dataSource).toBeNull();
    });
});
