/**
 */
import { describe, test, expect, beforeEach } from 'vitest';
import { NodeEnvironment } from '../src/node-environment';
import { StandardEnvironment } from '@ndigo/context';

describe('NodeEnvironment', () => {
    beforeEach(() => {
        // Reset process.env to clean state
        Object.keys(process.env).forEach((key) => {
            delete process.env[key];
        });
    });

    test('should extend StandardEnvironment', () => {
        const env = new NodeEnvironment();
        expect(env).toBeInstanceOf(StandardEnvironment);
    });

    test('should include process.env properties', () => {
        process.env.TEST_VAR = 'hello';
        process.env.ANOTHER_VAR = 'world';

        const env = new NodeEnvironment();

        expect(env.getProperty('TEST_VAR')).toBe('hello');
        expect(env.getProperty('ANOTHER_VAR')).toBe('world');
    });

    test('should allow overriding with propertySources', () => {
        process.env.TEST_VAR = 'original';

        const customSource = { TEST_VAR: 'overridden', NEW_VAR: 'new' };
        const env = new NodeEnvironment([customSource]);

        expect(env.getProperty('TEST_VAR')).toBe('overridden');
        expect(env.getProperty('NEW_VAR')).toBe('new');
    });

    test('should prioritize propertySources over process.env', () => {
        process.env.TEST_VAR = 'process-value';
        const customSource = { TEST_VAR: 'source-value' };
        const env = new NodeEnvironment([customSource]);

        // The custom source should override the process.env
        expect(env.getProperty('TEST_VAR')).toBe('source-value');
    });

    test('should handle empty propertySources', () => {
        const env = new NodeEnvironment([]);
        const result = env.getProperty('NONEXISTENT');
        expect(result === null || result === undefined).toBe(true);
    });

    test('should register process.env under the systemEnvironment name', () => {
        process.env.TEST_VAR = 'hello';

        const env = new NodeEnvironment();

        expect(env.getPropertySources().get('systemEnvironment')).toBeDefined();
        expect(env.getPropertySources().get('systemEnvironment')?.getProperty('TEST_VAR')).toBe('hello');
    });

    test('should snapshot process.env at construction (post-boot mutation invisible)', () => {
        process.env.TEST_VAR = 'before';

        const env = new NodeEnvironment();
        process.env.TEST_VAR = 'after';

        expect(env.getProperty('TEST_VAR')).toBe('before');
    });

    test('refresh should re-snapshot process.env in place', () => {
        process.env.TEST_VAR = 'before';

        const env = new NodeEnvironment();
        process.env.TEST_VAR = 'after';

        expect(env.getProperty('TEST_VAR')).toBe('before');

        env.refresh();

        expect(env.getProperty('TEST_VAR')).toBe('after');
    });

    test('refresh should keep the systemEnvironment position', () => {
        const customSource = { PORT: '9999' };
        const env = new NodeEnvironment([customSource]);
        process.env.PORT = '8080';

        expect(env.getProperty('PORT')).toBe('9999'); // custom source wins

        env.refresh();

        // Position kept: custom source still first, still wins.
        expect(env.getProperty('PORT')).toBe('9999');
        expect(
            env
                .getPropertySources()
                .toArray()
                .map((s) => s.name)
        ).toEqual(['source:0', 'systemEnvironment']);
    });

    test('maps NDIGO_PROP_ aliases to dotted property keys', () => {
        process.env.NDIGO_PROP_NOTIFICATIONS__WEBHOOK_URL = 'https://example.test/hook';
        process.env.NDIGO_PROP_STATIC_FILES__HELP_DIR = '/srv/help';
        process.env.NDIGO_PROP_STATIC_FILES__ASSETS_DIR = '/srv/assets';
        process.env.NDIGO_PROP_DEBUG = 'true';
        const env = new NodeEnvironment();

        expect(env.getProperty('notifications.webhookUrl')).toBe('https://example.test/hook');
        expect(env.getProperty('staticFiles.helpDir')).toBe('/srv/help');
        expect(env.getProperty('staticFiles.assetsDir')).toBe('/srv/assets');
        expect(env.getProperty('debug')).toBe('true');
    });

    test('accepts mixed-case camelCase alias segments verbatim', () => {
        process.env.NDIGO_PROP_staticFiles__helpDir = '/camel';
        const env = new NodeEnvironment();

        expect(env.getProperty('staticFiles.helpDir')).toBe('/camel');
    });

    test('an explicit dotted env key wins over an alias for the same path', () => {
        process.env['notifications.webhookUrl'] = 'exact';
        process.env.NDIGO_PROP_NOTIFICATIONS__WEBHOOK_URL = 'alias';
        const env = new NodeEnvironment();

        expect(env.getProperty('notifications.webhookUrl')).toBe('exact');
    });

    test('refresh re-snapshots expanded aliases', () => {
        process.env.NDIGO_PROP_STATIC_FILES__HELP_DIR = '/before';
        const env = new NodeEnvironment();
        process.env.NDIGO_PROP_STATIC_FILES__HELP_DIR = '/after';

        expect(env.getProperty('staticFiles.helpDir')).toBe('/before');
        env.refresh();
        expect(env.getProperty('staticFiles.helpDir')).toBe('/after');
    });

    test('ignores malformed aliases with empty segments', () => {
        process.env.NDIGO_PROP_ = 'empty';
        process.env.NDIGO_PROP_STATIC_FILES____HELP = 'malformed';
        const env = new NodeEnvironment();

        expect(env.getProperty('staticFiles.helpDir')).toBeUndefined();
        expect(env.getProperty('STATIC_FILES__HELP')).toBeUndefined();
        expect(env.getProperty('NDIGO_PROP_STATIC_FILES____HELP')).toBe('malformed');
    });
});
