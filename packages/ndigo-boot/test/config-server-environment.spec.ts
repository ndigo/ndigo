// @vitest-environment node
/**
 * The `NDIGO_CONFIG_SERVER_*` environment contract (`configServerFromEnvironment`
 * + the builder convenience method) and the documented test seams (`fetch`,
 * `scheduler`) exercised against a real local HTTP stub with ETag/304.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { CONFIG_REFRESH_EVENT, configuration, defaultValue, property, refreshScope } from '@ndigo/context';
import type { ConfigurableEnvironment } from '@ndigo/context';
import {
    ApplicationBuilder,
    configurationProperties,
    configServerFromEnvironment,
    CONFIG_SERVER_ENV,
} from '../src/index';

@configuration
class BootConfig {}

@configurationProperties('server')
@refreshScope
class RemoteServerConfig {
    @property('port', Number) @defaultValue('8080') port!: number;
}

describe('configServerFromEnvironment', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
    });

    test('returns null when the URL is unset or blank', () => {
        expect(configServerFromEnvironment({ env: {} })).toBeNull();
        expect(configServerFromEnvironment({ env: { NDIGO_CONFIG_SERVER_URL: '   ' } })).toBeNull();
    });

    test('maps the full environment contract into RemoteSourceInit', () => {
        const options = configServerFromEnvironment({
            env: {
                NDIGO_CONFIG_SERVER_URL: ' https://cfg.internal/app.json ',
                NDIGO_CONFIG_SERVER_POLL_MS: '30000',
                NDIGO_CONFIG_SERVER_OPTIONAL: 'false',
                NDIGO_CONFIG_SERVER_TIMEOUT_MS: '2500',
                NDIGO_CONFIG_SERVER_TOKEN: 's3cret-token',
            },
        });

        expect(options).toEqual({
            url: 'https://cfg.internal/app.json',
            pollMs: 30_000,
            optional: false,
            fetchTimeoutMs: 2500,
            headers: { Authorization: 'Bearer s3cret-token' },
        });
    });

    test('supports a literal Authorization header for non-Bearer schemes', () => {
        const options = configServerFromEnvironment({
            env: {
                NDIGO_CONFIG_SERVER_URL: 'https://cfg.internal/app.json',
                NDIGO_CONFIG_SERVER_AUTHORIZATION: 'Basic dXNlcjpwYXNz',
            },
        });

        expect(options?.headers).toEqual({ Authorization: 'Basic dXNlcjpwYXNz' });
    });

    test('fails loudly when TOKEN and AUTHORIZATION are both set', () => {
        expect(() =>
            configServerFromEnvironment({
                env: {
                    NDIGO_CONFIG_SERVER_URL: 'https://cfg.internal/app.json',
                    NDIGO_CONFIG_SERVER_TOKEN: 'token',
                    NDIGO_CONFIG_SERVER_AUTHORIZATION: 'Basic abc',
                },
            })
        ).toThrow(/NDIGO_CONFIG_SERVER_TOKEN and NDIGO_CONFIG_SERVER_AUTHORIZATION are mutually exclusive/);
    });

    test('rejects malformed numbers and invalid optional values, naming the variable', () => {
        const url = 'https://cfg.internal/app.json';
        expect(() =>
            configServerFromEnvironment({ env: { NDIGO_CONFIG_SERVER_URL: url, NDIGO_CONFIG_SERVER_POLL_MS: 'soon' } })
        ).toThrow(/NDIGO_CONFIG_SERVER_POLL_MS must be a non-negative integer/);
        expect(() =>
            configServerFromEnvironment({ env: { NDIGO_CONFIG_SERVER_URL: url, NDIGO_CONFIG_SERVER_POLL_MS: '-1' } })
        ).toThrow(/NDIGO_CONFIG_SERVER_POLL_MS/);
        expect(() =>
            configServerFromEnvironment({
                env: { NDIGO_CONFIG_SERVER_URL: url, NDIGO_CONFIG_SERVER_TIMEOUT_MS: '0' },
            })
        ).toThrow(/NDIGO_CONFIG_SERVER_TIMEOUT_MS must be an integer >= 1/);
        expect(() =>
            configServerFromEnvironment({
                env: { NDIGO_CONFIG_SERVER_URL: url, NDIGO_CONFIG_SERVER_OPTIONAL: 'maybe' },
            })
        ).toThrow(/NDIGO_CONFIG_SERVER_OPTIONAL must be "true" or "false"/);
    });

    test('blank optional values count as unset (defaults apply)', () => {
        const options = configServerFromEnvironment({
            env: {
                NDIGO_CONFIG_SERVER_URL: 'https://cfg.internal/app.json',
                NDIGO_CONFIG_SERVER_POLL_MS: '  ',
                NDIGO_CONFIG_SERVER_OPTIONAL: '',
                NDIGO_CONFIG_SERVER_TOKEN: ' ',
            },
        });

        expect(options).toEqual({ url: 'https://cfg.internal/app.json' });
    });

    test('merges explicit headers after the env Authorization header (explicit wins)', () => {
        const options = configServerFromEnvironment({
            env: {
                NDIGO_CONFIG_SERVER_URL: 'https://cfg.internal/app.json',
                NDIGO_CONFIG_SERVER_TOKEN: 'token',
            },
            headers: { 'X-Tenant': 'acme', Authorization: 'Bearer override' },
        });

        expect(options?.headers).toEqual({ Authorization: 'Bearer override', 'X-Tenant': 'acme' });
    });

    test('forwards the fetch and scheduler seams', () => {
        const fetchSeam = vi.fn() as unknown as typeof globalThis.fetch;
        const scheduler = {
            setInterval: () => 0,
            clearInterval: () => {},
        };
        const options = configServerFromEnvironment({
            env: { NDIGO_CONFIG_SERVER_URL: 'https://cfg.internal/app.json' },
            fetch: fetchSeam,
            scheduler,
        });

        expect(options?.fetch).toBe(fetchSeam);
        expect(options?.scheduler).toBe(scheduler);
    });

    test('reads the process environment by default (browser-safe getEnv)', () => {
        vi.stubEnv(CONFIG_SERVER_ENV.url, 'https://cfg.internal/app.json');
        vi.stubEnv(CONFIG_SERVER_ENV.pollMs, '15000');

        expect(configServerFromEnvironment()).toEqual({
            url: 'https://cfg.internal/app.json',
            pollMs: 15_000,
        });
    });
});

describe('config server env contract against a local HTTP stub', () => {
    test('builder method is a no-op when NDIGO_CONFIG_SERVER_URL is unset', async () => {
        const app = new ApplicationBuilder([BootConfig]);
        app.configServerFromEnvironment({ env: {} });
        const context = await app.run();
        expect(app.configServerSource).toBeNull();
        context.destroy();
    });

    test('local HTTP stub with ETag/304 + injected fetch and scheduler', async () => {
        let document = JSON.stringify({ server: { port: '4100' } });
        let etag = '"v1"';
        const seen: Array<{ ifNoneMatch?: string; authorization?: string }> = [];
        const server = createServer((req, res) => {
            seen.push({
                ifNoneMatch: req.headers['if-none-match'] as string | undefined,
                authorization: req.headers.authorization,
            });
            if (req.headers['if-none-match'] === etag) {
                res.writeHead(304, { ETag: etag }).end();
                return;
            }
            res.writeHead(200, { 'Content-Type': 'application/json', ETag: etag }).end(document);
        });
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        const { port } = server.address() as AddressInfo;

        const ticks: Array<() => void> = [];
        const scheduler = {
            setInterval: vi.fn((callback: () => void) => {
                ticks.push(callback);
                return ticks.length - 1;
            }),
            clearInterval: vi.fn(),
        };

        const app = new ApplicationBuilder([BootConfig, RemoteServerConfig]);
        app.configServerFromEnvironment({
            env: {
                NDIGO_CONFIG_SERVER_URL: `http://127.0.0.1:${port}/config.json`,
                NDIGO_CONFIG_SERVER_POLL_MS: '1000',
                NDIGO_CONFIG_SERVER_OPTIONAL: 'false',
                NDIGO_CONFIG_SERVER_TOKEN: 'stub-token',
            },
            // Even `globalThis.fetch` as an explicit seam skips the https:
            // scheme check — the local test stub seam.
            fetch: globalThis.fetch,
            scheduler,
        });

        const context = await app.run();
        try {
            expect(context.getValue<RemoteServerConfig>('remoteServerConfig').port).toBe(4100);
            expect(seen[0]?.authorization).toBe('Bearer stub-token');
            expect(scheduler.setInterval).toHaveBeenCalledWith(expect.any(Function), 1000);
            expect(ticks.length).toBe(1);

            // Unchanged ETag → 304 → no rebind.
            const environment = context.environment as ConfigurableEnvironment;
            const refreshSpy = vi.fn();
            environment.on(CONFIG_REFRESH_EVENT, refreshSpy);
            expect(await app.configServerSource?.load()).toBe(false);
            expect(seen[1]?.ifNoneMatch).toBe('"v1"');
            expect(refreshSpy).not.toHaveBeenCalled();

            // A real change + a scheduler tick → refresh → @refreshScope rebind.
            document = JSON.stringify({ server: { port: '4200' } });
            etag = '"v2"';
            const refreshed = new Promise<void>((resolve) => environment.on(CONFIG_REFRESH_EVENT, () => resolve()));
            ticks[0]?.();
            await refreshed;
            expect(context.getValue<RemoteServerConfig>('remoteServerConfig').port).toBe(4200);
        } finally {
            context.close();
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
        expect(scheduler.clearInterval).toHaveBeenCalled();
    });
});
