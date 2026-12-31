/**
 * Exposure-model and `management.*`-section specs.
 */
// @vitest-environment node
import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { type ConfigurableEnvironment, MetadataConfigApplicationContext, StandardEnvironment } from '@ndigo/context';
import { NodeAutoConfiguration, NodeDispatcher, NodeHTTPServerAdapter } from '@ndigo/platform-node';
import {
    registerMetricSnapshotProvider,
    unregisterMetricSnapshotProvider,
    type MetricSnapshot,
} from '@ndigo/telemetry';
import { ManagementAutoConfiguration } from '../src/management-auto-configuration';
import {
    readManagementSettings,
    resolveExposure,
    resolveExposureState,
    MANAGEMENT_ENDPOINT_IDS,
} from '../src/management-properties';
import { MANAGEMENT_EXPOSURE, type ManagementExposure } from '../src/management-exposure';

const NEW_ENDPOINTS = ['/info', '/loggers', '/env', '/configprops'];

interface Booted {
    context: MetadataConfigApplicationContext;
    adapter: NodeHTTPServerAdapter;
    base: string;
}

/**
 * The documented options channel is subclassing (the OpenAPI docs pattern):
 * a class overriding the constructor options, registered like any source.
 */
function managementWith(
    options: ConstructorParameters<typeof ManagementAutoConfiguration>[0]
): typeof ManagementAutoConfiguration {
    return class extends ManagementAutoConfiguration {
        constructor() {
            super(options);
        }
    };
}

/** Boots a management context and returns a bound HTTP base URL. */
async function boot(
    Management: typeof ManagementAutoConfiguration = ManagementAutoConfiguration,
    configure: (context: MetadataConfigApplicationContext) => void = () => {}
): Promise<Booted> {
    const context = new MetadataConfigApplicationContext('actuator-exposure');
    configure(context);
    context.register(NodeAutoConfiguration);
    context.register(Management);
    context.refresh();
    const dispatcher = context.getValue<NodeDispatcher>('dispatcher');
    const adapter = new NodeHTTPServerAdapter(dispatcher);
    await adapter.listen(0, '127.0.0.1');
    const server = adapter.server;
    if (
        typeof server !== 'object' ||
        server === null ||
        !('address' in server) ||
        typeof server.address !== 'function'
    ) {
        throw new Error('Expected the adapter to expose a bound Node server');
    }
    const address = server.address() as { port: number };
    return { context, adapter, base: `http://127.0.0.1:${address.port}` };
}

describe('resolveExposure', () => {
    test('defaults to health + metrics', () => {
        expect([...resolveExposure()]).toEqual(['health', 'metrics']);
    });

    test('the wildcard expands to every known id', () => {
        expect([...resolveExposure(['*'])].sort()).toEqual([...MANAGEMENT_ENDPOINT_IDS].sort());
    });

    test('exclude wins over include; unknown ids are dropped', () => {
        expect([...resolveExposure(['*'], ['env', 'bogus'])].sort()).toEqual(
            MANAGEMENT_ENDPOINT_IDS.filter((id) => id !== 'env').sort()
        );
    });
});

describe('resolveExposureState', () => {
    test('reports every endpoint sorted by id with the default posture', () => {
        expect(resolveExposureState(undefined)).toEqual([
            { id: 'configprops', path: '/configprops', exposed: false },
            { id: 'env', path: '/env', exposed: false },
            { id: 'health', path: '/health', exposed: true },
            { id: 'info', path: '/info', exposed: false },
            { id: 'loggers', path: '/loggers', exposed: false },
            { id: 'metrics', path: '/metrics', exposed: true },
        ]);
    });

    test('reads the config section and lets programmatic options win', () => {
        const environment = new StandardEnvironment([
            { management: { endpoints: { exposure: { include: ['loggers', 'env'], exclude: ['env'] } } } },
        ]);
        const exposed = (rows: ReturnType<typeof resolveExposureState>): string[] =>
            rows.filter((row) => row.exposed).map((row) => row.id);
        expect(exposed(resolveExposureState(environment))).toEqual(['loggers']);
        // The programmatic include wins; an omitted exclude still inherits the
        // config section's exclusion (each option overrides per field).
        expect(exposed(resolveExposureState(environment, { include: ['*'] }))).toEqual([
            'configprops',
            'health',
            'info',
            'loggers',
            'metrics',
        ]);
        expect(exposed(resolveExposureState(environment, { include: ['*'], exclude: [] }))).toEqual([
            'configprops',
            'env',
            'health',
            'info',
            'loggers',
            'metrics',
        ]);
        expect(exposed(resolveExposureState(environment, { include: ['*'], exclude: ['env'] }))).not.toContain('env');
    });

    test('ManagementAutoConfiguration publishes the effective exposure under MANAGEMENT_EXPOSURE', async () => {
        const { context, adapter } = await boot(managementWith({ exposure: { include: ['*'], exclude: ['env'] } }));
        try {
            const exposure = context.getValue<ManagementExposure>(MANAGEMENT_EXPOSURE);
            expect(exposure.endpoints.find((row) => row.id === 'env')).toEqual({
                id: 'env',
                path: '/env',
                exposed: false,
            });
            expect(exposure.endpoints.find((row) => row.id === 'info')?.exposed).toBe(true);
            // Structural readers (e.g. @ndigo/inspect) use the token description key.
            // oxlint-disable-next-line @ndigo/no-string-token-lookup -- verify the published structural key
            const structural = context.getValue<ManagementExposure>('managementExposure');
            expect(structural.endpoints).toEqual(exposure.endpoints);
        } finally {
            await adapter.close();
        }
    });
});

describe('readManagementSettings', () => {
    test('no environment: the documented defaults', () => {
        const settings = readManagementSettings(undefined);
        expect(settings.endpoints.exposure.include).toEqual(['health', 'metrics']);
        expect(settings.endpoints.exposure.exclude).toEqual([]);
        expect(settings.endpoints.env.showValues).toBe(false);
        expect(settings.health.groups).toEqual({});
    });

    test('a configuration source drives exposure, showValues and groups', async () => {
        const { context, adapter, base } = await boot(undefined, (ctx) => {
            const registry = (ctx.environment as ConfigurableEnvironment).getPropertySources();
            registry.addLast('application', {
                management: {
                    endpoints: { exposure: { include: ['loggers'], exclude: [] }, env: { showValues: true } },
                    health: { groups: { core: { include: ['telemetry'] } } },
                },
            });
        });
        try {
            const settings = readManagementSettings(context.environment);
            expect(settings.endpoints.exposure.include).toEqual(['loggers']);
            expect(settings.endpoints.env.showValues).toBe(true);
            expect(settings.health.groups).toEqual({ core: { include: ['telemetry'] } });

            // The read section drives what is served: loggers on, env off.
            expect((await fetch(`${base}/loggers`)).status).toBe(200);
            expect((await fetch(`${base}/env`)).status).toBe(404);
        } finally {
            await adapter.close();
        }
    });
});

describe('Prometheus unit suffixes (management.endpoints.metrics)', () => {
    const durationSnapshot = (): MetricSnapshot => ({
        name: 'http.server.request.duration',
        description: '',
        unit: 's',
        type: 'histogram',
        points: [
            {
                attributes: {},
                value: {
                    kind: 'histogram',
                    count: 2,
                    sum: 0.51,
                    min: 0.1,
                    max: 0.41,
                    buckets: [{ count: 2, low: 0, high: 0.005 }],
                },
            },
        ],
    });

    test('unitSuffixes defaults to true', () => {
        expect(readManagementSettings(undefined).endpoints.metrics.unitSuffixes).toBe(true);
    });

    test('the configuration section turns exposition suffixes off', async () => {
        registerMetricSnapshotProvider({ snapshot: async () => [durationSnapshot()] });
        const { adapter, base } = await boot(undefined, (ctx) => {
            (ctx.environment as ConfigurableEnvironment).getPropertySources().addLast('application', {
                management: { endpoints: { metrics: { unitSuffixes: false } } },
            });
        });
        try {
            const body = await (await fetch(`${base}/metrics`)).text();
            expect(body).toContain('# TYPE http_server_request_duration_count counter');
            expect(body).not.toContain('_seconds');
        } finally {
            unregisterMetricSnapshotProvider();
            await adapter.close();
        }
    });
});

describe('exposure gating', () => {
    describe('default posture: health + metrics only', () => {
        let booted: Booted;

        beforeAll(async () => {
            booted = await boot();
        });
        afterAll(async () => await booted.adapter.close());

        test('health and metrics serve', async () => {
            for (const path of ['/health', '/metrics']) {
                // oxlint-disable-next-line no-await-in-loop -- isolated requests; assertions stay independent.
                const res = await fetch(`${booted.base}${path}`);
                expect(res.status).toBe(200);
            }
        });

        test('the new endpoints are not served (their registered routes answer 404)', async () => {
            for (const path of NEW_ENDPOINTS) {
                // oxlint-disable-next-line no-await-in-loop -- isolated requests; assertions stay independent.
                const res = await fetch(`${booted.base}${path}`);
                expect(res.status, `${path} must not be served by default`).toBe(404);
            }
        });
    });

    describe('include: ["*"] registers every endpoint', () => {
        let booted: Booted;

        beforeAll(async () => {
            booted = await boot(managementWith({ exposure: { include: ['*'] } }));
        });
        afterAll(async () => await booted.adapter.close());

        test('every management endpoint serves', async () => {
            for (const path of ['/health', '/metrics', '/info', '/loggers', '/env', '/configprops']) {
                // oxlint-disable-next-line no-await-in-loop -- isolated requests; assertions stay independent.
                const res = await fetch(`${booted.base}${path}`);
                expect(res.status, `${path} must serve under include:["*"]`).toBe(200);
            }
        });
    });

    describe('exclude wins', () => {
        let booted: Booted;

        beforeAll(async () => {
            booted = await boot(managementWith({ exposure: { include: ['*'], exclude: ['env'] } }));
        });
        afterAll(async () => await booted.adapter.close());

        test('/env is withheld while the rest serve', async () => {
            // oxlint-disable-next-line no-await-in-loop -- isolated requests; assertions stay independent.
            expect((await fetch(`${booted.base}/env`)).status).toBe(404);
            expect((await fetch(`${booted.base}/configprops`)).status).toBe(200);
            expect((await fetch(`${booted.base}/loggers`)).status).toBe(200);
        });
    });
});
