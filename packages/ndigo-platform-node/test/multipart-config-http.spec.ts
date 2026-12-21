// @vitest-environment node
import { describe, expect, test } from 'vitest';
import { MetadataConfigApplicationContext, StandardEnvironment } from '@ndigo/context';
import { NodeAutoConfiguration } from '../src/node-auto-configuration';
import { HTTP_SERVER } from '../src/context-tokens';
import type { HTTPServer } from '../src/http-server';

/** A multipart body comfortably larger than a tiny configured request cap. */
function multipartBody(boundary: string): string {
    return [
        `--${boundary}`,
        'Content-Disposition: form-data; name="file"; filename="note.txt"',
        'Content-Type: text/plain',
        '',
        'x'.repeat(64),
        `--${boundary}--`,
        '',
    ].join('\r\n');
}

describe('server.multipart configuration', () => {
    test('NodeAutoConfiguration passes configured limits to the default adapter', async () => {
        const context = new MetadataConfigApplicationContext('multipart-config');
        context.setEnvironment(new StandardEnvironment([{ 'server.multipart.maxRequestSize': 24 }]));
        context.register(NodeAutoConfiguration);
        context.refresh();
        expect(context.environment.getProperty('server.multipart.maxRequestSize')).toBe(24);

        const server = context.getValue<HTTPServer>(HTTP_SERVER);
        await server.start();
        try {
            const { port } = (server.server as { address(): { port: number } }).address();
            const boundary = '----ndigoConfiguredLimit';
            const response = await fetch(`http://127.0.0.1:${port}/upload`, {
                method: 'POST',
                headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
                body: multipartBody(boundary),
            });
            // The parser cap comes from configuration, so the oversize upload
            // is a 413 before any handler (there is none here) can see it.
            expect(response.status).toBe(413);
        } finally {
            await server.close();
        }
    });
});
