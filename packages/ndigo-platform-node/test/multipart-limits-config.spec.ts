// @vitest-environment node
import { describe, expect, test } from 'vitest';
import { GenericApplicationContext, StandardEnvironment } from '@ndigo/context';
import { declaredConfigurationProperties, resolveConfigurationProperties } from '@ndigo/boot';
import { MultipartLimitsConfig, multipartLimitsOf } from '../src/multipart-limits-config';

/** Binds the config against a context carrying the given property map. */
function bind(properties: Record<string, unknown>): MultipartLimitsConfig {
    const context = new GenericApplicationContext('multipart-config');
    context.setEnvironment(new StandardEnvironment([properties]));
    return resolveConfigurationProperties(MultipartLimitsConfig, context).instance;
}

describe('MultipartLimitsConfig', () => {
    test('declares every server.multipart key for inspect', () => {
        const keys = declaredConfigurationProperties(MultipartLimitsConfig).map((entry) => entry.key);

        expect(keys).toHaveLength(7);
        expect(keys).toEqual(
            expect.arrayContaining([
                'server.multipart.maxFileSize',
                'server.multipart.maxRequestSize',
                'server.multipart.maxFiles',
                'server.multipart.maxFields',
                'server.multipart.maxParts',
                'server.multipart.maxFieldSize',
                'server.multipart.fileThreshold',
            ])
        );
    });

    test('binds only the keys that are present, coercing env strings', () => {
        const config = bind({
            'server.multipart.maxFileSize': '2048',
            'server.multipart.maxFiles': '3',
        });

        expect(config.maxFileSize).toBe(2048);
        expect(config.maxFiles).toBe(3);
        expect(config.maxRequestSize).toBeUndefined();
    });

    test('rejects a negative limit', () => {
        expect(() => bind({ 'server.multipart.maxFileSize': '-1' })).toThrow();
    });

    test('projects set limits and drops unset ones', () => {
        expect(multipartLimitsOf(bind({ 'server.multipart.maxFiles': '3' }))).toEqual({ maxFiles: 3 });
        expect(multipartLimitsOf(bind({}))).toBeUndefined();
    });
});
