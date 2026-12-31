/**
 * Boot-time warnings for partial nested-object overrides across property
 * sources (top-level precedence silently hides sibling keys otherwise).
 */
import { describe, expect, test, vi } from 'vitest';
import { StandardEnvironment } from '@ndigo/context';
import { ApplicationBuilder } from '../src/application-builder';

class AppConfig {}

describe('boot property-shadowing warning', () => {
    test('warns with both sources and each shadowed sibling key', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const environment = new StandardEnvironment();
        environment.getPropertySources().addFirst('systemEnvironment', { 'staticFiles.helpDir': '/srv/help' });
        environment.getPropertySources().addLast('application', {
            staticFiles: { assetsDir: '/srv/assets', maxFileSizeBytes: 100 },
        });
        const context = await new ApplicationBuilder([AppConfig]).environment(environment).run();
        try {
            expect(environment.getProperty('staticFiles.helpDir')).toBe('/srv/help');
            expect(environment.getProperty('staticFiles.assetsDir')).toBeUndefined();

            const messages = warn.mock.calls.map((call) => String(call[0]));
            expect(
                messages.some(
                    (message) =>
                        message.includes('systemEnvironment') &&
                        message.includes('application') &&
                        message.includes('staticFiles.assetsDir') &&
                        message.includes('staticFiles.maxFileSizeBytes')
                )
            ).toBe(true);
        } finally {
            warn.mockRestore();
            context.close();
        }
    });

    test('stays silent when the higher object includes every lower sibling key', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const environment = new StandardEnvironment();
        environment.getPropertySources().addFirst('systemEnvironment', {
            staticFiles: { helpDir: '/srv/help', assetsDir: '/srv/assets' },
        });
        environment.getPropertySources().addLast('application', {
            staticFiles: { assetsDir: '/old-assets' },
        });
        const context = await new ApplicationBuilder([AppConfig]).environment(environment).run();
        try {
            expect(warn).not.toHaveBeenCalled();
        } finally {
            warn.mockRestore();
            context.close();
        }
    });

    test('does not warn for scalar overrides', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const environment = new StandardEnvironment();
        environment.getPropertySources().addFirst('systemEnvironment', { server: 'compact' });
        environment.getPropertySources().addLast('application', { server: { port: 8080 } });
        const context = await new ApplicationBuilder([AppConfig]).environment(environment).run();
        try {
            expect(warn).not.toHaveBeenCalled();
        } finally {
            warn.mockRestore();
            context.close();
        }
    });
});
