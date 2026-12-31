// @vitest-environment node
/**
 * StaticController method semantics over a real HTTP server: GET/HEAD, 405 for
 * other methods, and the OPTIONS preflight carve-out (404 when unanswered).
 */
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { MetadataConfigApplicationContext } from '@ndigo/context';
import { NodeAutoConfiguration } from '../src/node-auto-configuration';
import type { NodeDispatcher } from '../src/node-dispatcher';
import { NodeHTTPServerAdapter } from '../src/node-http-server-adapter';
import { StaticController } from '../src/static-controller';

let root: string;
let adapter: NodeHTTPServerAdapter;
let base: string;

beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'ndigo-static-controller-'));
    await writeFile(join(root, 'report.txt'), 'report body\n');
    const context = new MetadataConfigApplicationContext('static-controller');
    context.register(NodeAutoConfiguration);
    context.setValue(StaticController.name, new StaticController(root));
    context.refresh();
    const dispatcher = context.getValue<NodeDispatcher>('dispatcher');
    adapter = new NodeHTTPServerAdapter(dispatcher);
    await adapter.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(adapter.server as { address(): AddressInfo }).address().port}`;
});

afterAll(async () => {
    await adapter?.close();
    await rm(root, { recursive: true, force: true });
});

describe('StaticController', () => {
    test('serves GET under /static and HEAD without a body', async () => {
        const get = await fetch(`${base}/static/report.txt`);
        expect(get.status).toBe(200);
        expect(await get.text()).toBe('report body\n');

        const head = await fetch(`${base}/static/report.txt`, { method: 'HEAD' });
        expect(head.status).toBe(200);
        expect(head.headers.get('content-length')).toBe('12');
        expect(await head.text()).toBe('');
    });

    test('rejects other methods on the mapped path with 405 and Allow', async () => {
        const res = await fetch(`${base}/static/report.txt`, { method: 'POST' });
        expect(res.status).toBe(405);
        expect(res.headers.get('allow')).toBe('GET');
    });

    test('OPTIONS is dispatched for preflight and ends as 404 without a CORS interceptor', async () => {
        const res = await fetch(`${base}/static/report.txt`, { method: 'OPTIONS' });
        expect(res.status).toBe(404);
        expect(await res.json()).toMatchObject({ type: 'urn:ndigo:not-found', status: 404 });
    });
});
