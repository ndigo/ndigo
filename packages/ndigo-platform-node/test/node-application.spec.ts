/**
 */
// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HTTP_SERVER, LANGUAGE_RESOLVER } from '../src/context-tokens';
import { createNodeApplication, createNodeContext } from '../src/node-application';
import type { NodeApplication, NodeApplicationInit } from '../src/node-application';
import { AcceptHeaderLanguageResolver } from '@ndigo/dispatcher';
import { ACCEPT_LANGUAGE_ATTRIBUTE, type Route } from '@ndigo/router';

class EmptyConfiguration {}

describe('createNodeApplication', () => {
    let apps: NodeApplication[] = [];
    let savedPort: string | undefined;

    beforeEach(() => {
        // `PORT` wins over the requested port (documented precedence), so pin
        // it to 0: even a concurrent spec that mutates the shared environment
        // can never make these tests bind a fixed port.
        savedPort = process.env.PORT;
        process.env.PORT = '0';
        apps = [];
    });

    afterEach(async () => {
        await Promise.all(apps.map((app) => app.close()));
        if (savedPort === undefined) {
            delete process.env.PORT;
        } else {
            process.env.PORT = savedPort;
        }
    });

    async function boot(init: Partial<NodeApplicationInit> = {}): Promise<NodeApplication> {
        const app = await createNodeApplication([EmptyConfiguration], { shutdown: false, port: 0, ...init });
        apps.push(app);
        return app;
    }

    test('port: 0 boots and reports the kernel-assigned port', async () => {
        const app = await boot();

        expect(app.server.isRunning).toBe(true);
        expect(app.port).toBeGreaterThan(0);
        expect(app.server.port).toBe(app.port);
    });

    test('await using releases through Symbol.asyncDispose, idempotently', async () => {
        const app = await boot();
        expect(app.server.isRunning).toBe(true);

        await app[Symbol.asyncDispose]();
        expect(app.server.isRunning).toBe(false);

        // The signal-drain teardown and a scope exit share the guarded close.
        await app[Symbol.asyncDispose]();
        expect(app.server.isRunning).toBe(false);
    });

    test('beforeStart runs after refresh and before the socket binds', async () => {
        let serverRunningDuringHook: boolean | undefined;
        let dispatcherReadyDuringHook: boolean | undefined;

        const app = await boot({
            beforeStart: (context) => {
                serverRunningDuringHook = context.getValue(HTTP_SERVER).isRunning;
                dispatcherReadyDuringHook = context.hasValue('dispatcher');
            },
        });

        expect(serverRunningDuringHook).toBe(false);
        expect(dispatcherReadyDuringHook).toBe(true);
        expect(app.server.isRunning).toBe(true);
    });

    test('configureBuilder extends the builder before run()', async () => {
        const app = await boot({
            configureBuilder: (builder) => {
                builder.defaults({ 'made.by': 'hook' });
            },
        });

        expect(app.context.environment.getProperty('made.by')).toBe('hook');
    });

    test('extra resources close after the server and before the context', async () => {
        let serverStoppedWhenResourceClosed: boolean | undefined;
        let contextAliveWhenResourceClosed: boolean | undefined;

        const app = await boot({
            resources: [
                {
                    close: () => {
                        serverStoppedWhenResourceClosed = !app.server.isRunning;
                        contextAliveWhenResourceClosed = app.context.isActive;
                    },
                },
            ],
        });

        await app.close();

        expect(serverStoppedWhenResourceClosed).toBe(true);
        expect(contextAliveWhenResourceClosed).toBe(true);
    });

    test('close() is idempotent', async () => {
        const app = await boot();

        await app.close();
        await app.close();

        expect(app.server.isRunning).toBe(false);
    });

    test('platform: false leaves HTTP_SERVER unregistered and fails loud', async () => {
        await expect(createNodeApplication([EmptyConfiguration], { platform: false, shutdown: false })).rejects.toThrow(
            /no HTTP_SERVER/
        );
    });

    test('shutdown wiring is installed by default and removed by close()', async () => {
        const baseline = process.listenerCount('SIGINT');

        const app = await createNodeApplication([EmptyConfiguration], { port: 0 });
        apps.push(app);
        expect(process.listenerCount('SIGINT')).toBe(baseline + 1);

        await app.close();
        expect(process.listenerCount('SIGINT')).toBe(baseline);
    });

    test('shutdown: false leaves the signal listeners untouched', async () => {
        const baseline = process.listenerCount('SIGTERM');

        await boot();

        expect(process.listenerCount('SIGTERM')).toBe(baseline);
    });

    test('loads ./config/application.json through the default reader', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'ndigo-run-node-'));
        const savedLocation = process.env.NDIGO_CONFIG_LOCATION;
        process.env.NDIGO_CONFIG_LOCATION = dir;
        try {
            await writeFile(join(dir, 'application.json'), '{"probe":{"value":"from-file"}}', 'utf8');

            const app = await boot();

            expect(app.context.environment.getProperty('probe.value')).toBe('from-file');
        } finally {
            if (savedLocation === undefined) {
                delete process.env.NDIGO_CONFIG_LOCATION;
            } else {
                process.env.NDIGO_CONFIG_LOCATION = savedLocation;
            }
            await rm(dir, { recursive: true, force: true });
        }
    });

    test('configFiles: false skips file loading', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'ndigo-run-node-'));
        const savedLocation = process.env.NDIGO_CONFIG_LOCATION;
        process.env.NDIGO_CONFIG_LOCATION = dir;
        try {
            await writeFile(join(dir, 'application.json'), '{"probe":{"value":"from-file"}}', 'utf8');

            const app = await boot({ configFiles: false });

            expect(app.context.environment.getProperty('probe.value') ?? null).toBeNull();
        } finally {
            if (savedLocation === undefined) {
                delete process.env.NDIGO_CONFIG_LOCATION;
            } else {
                process.env.NDIGO_CONFIG_LOCATION = savedLocation;
            }
            await rm(dir, { recursive: true, force: true });
        }
    });
});

describe('createNodeContext', () => {
    let savedPort: string | undefined;

    beforeEach(() => {
        savedPort = process.env.PORT;
        process.env.PORT = '0';
    });

    afterEach(() => {
        if (savedPort === undefined) {
            delete process.env.PORT;
        } else {
            process.env.PORT = savedPort;
        }
    });

    test('boots the same assembly without binding a port or installing teardown', async () => {
        const baseline = process.listenerCount('SIGTERM');
        const context = await createNodeContext([EmptyConfiguration], { port: 0 });

        try {
            expect(context.isActive).toBe(true);
            expect(context.hasValue(HTTP_SERVER)).toBe(true);
            // The server entry exists but was never started: no socket bound.
            expect(context.getValue(HTTP_SERVER).isRunning).toBe(false);
            expect(process.listenerCount('SIGTERM')).toBe(baseline);
        } finally {
            context.close();
        }
        expect(context.isActive).toBe(false);
    });

    test('runs the beforeStart hook and hands the close to the caller', async () => {
        let ran = false;
        const context = await createNodeContext([EmptyConfiguration], {
            port: 0,
            beforeStart: () => {
                ran = true;
            },
        });

        expect(ran).toBe(true);
        context.close();
        expect(context.isActive).toBe(false);
    });

    test('scheduler.autoStart: false keeps the schedule registry from starting on refresh', async () => {
        const context = await createNodeContext([EmptyConfiguration], {
            port: 0,
            properties: { 'scheduler.autoStart': false },
        });

        try {
            // The entry exists, but the lifecycle did not auto-start it.
            expect(context.getValue<{ isRunning: boolean }>('scheduleRegistry').isRunning).toBe(false);
        } finally {
            context.close();
        }
    });

    test('the schedule registry auto-starts on refresh by default', async () => {
        const context = await createNodeContext([EmptyConfiguration], { port: 0 });

        try {
            expect(context.getValue<{ isRunning: boolean }>('scheduleRegistry').isRunning).toBe(true);
        } finally {
            context.close();
        }
    });

    test('a beforeStart failure closes the context and rethrows', async () => {
        await expect(
            createNodeContext([EmptyConfiguration], {
                beforeStart: () => {
                    throw new Error('hook failed');
                },
            })
        ).rejects.toThrow('hook failed');
    });

    test('exposes the configured language resolver through LANGUAGE_RESOLVER', async () => {
        const context = await createNodeContext([EmptyConfiguration], { port: 0 });

        try {
            const resolver = context.getValue(LANGUAGE_RESOLVER);
            // The dispatcher's language strategy reads the same entry by name.
            expect(resolver).toBe(context.getValue('languageResolver'));
            expect(resolver).toBeInstanceOf(AcceptHeaderLanguageResolver);

            const route = {
                attributes: { [ACCEPT_LANGUAGE_ATTRIBUTE]: 'fr-CH, fr;q=0.9, en;q=0.8' },
            } as unknown as Route;
            expect(resolver.resolveLanguage(route)).toBe('fr-CH');
        } finally {
            context.close();
        }
    });
});
