// @vitest-environment node
/**
 * StaticFileView mount-prefix resolution, optional render target, and problem
 * instance paths.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Route } from '@ndigo/router';
import { NODE_REQUEST_ATTRIBUTE, NODE_RESPONSE_ATTRIBUTE, type NodeRequest } from '../src/node-request';
import { StaticFileView } from '../src/static-file-view';
import { StaticResourceHandler } from '../src/static-resource-handler';

let root: string;

beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'ndigo-static-view-'));
    await writeFile(join(root, 'index.html'), '<h1>downloads</h1>\n');
    await writeFile(join(root, 'report.txt'), 'report body\n');
    await writeFile(join(root, 'blocked.exe'), 'MZ');
});

afterAll(async () => {
    await rm(root, { recursive: true, force: true });
});

function memorySink() {
    const captured: { status: number; headers: Record<string, string>; body: unknown } = {
        status: 200,
        headers: {},
        body: undefined,
    };
    const sink = {
        get headersSent() {
            return false;
        },
        writeHead(status: number, headers?: Record<string, string>): void {
            captured.status = status;
            if (headers) {
                for (const [name, value] of Object.entries(headers)) captured.headers[name.toLowerCase()] = value;
            }
        },
        write(chunk: string | Uint8Array): boolean {
            const piece = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            captured.body = captured.body === undefined ? piece : Buffer.concat([captured.body as Buffer, piece]);
            return true;
        },
        end(body?: unknown): void {
            if (body !== undefined) captured.body = body;
        },
        destroy(): void {},
    };
    return { captured, sink };
}

async function render(
    path: string,
    view: StaticFileView | ((route: Route) => Promise<void>)
): Promise<{ status: number; headers: Record<string, string>; body: unknown }> {
    const { captured, sink } = memorySink();
    const req = { headers: {}, body: {}, cookies: {}, session: {} } as NodeRequest;
    const route = {
        method: 'GET',
        path,
        raw: path,
        attributes: {
            [NODE_REQUEST_ATTRIBUTE]: req,
            [NODE_RESPONSE_ATTRIBUTE]: sink,
        },
        data: {},
        params: {},
        id: 't',
        length: 0,
    } as unknown as Route;
    if (typeof view === 'function') await view(route);
    else await view.render(null, route);
    return captured;
}

describe('StaticFileView', () => {
    test('serves a file beneath a mount prefix without a target argument', async () => {
        const res = await render('/downloads/report.txt', new StaticFileView(root, { mountPath: '/downloads' }));

        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toBe('text/plain;charset=utf-8');
        expect(Buffer.isBuffer(res.body) ? res.body.toString('utf-8') : String(res.body)).toBe('report body\n');
    });

    test('normalizes a trailing slash on mountPath and serves the mount root index', async () => {
        const res = await render('/downloads/', new StaticFileView(root, { mountPath: '/downloads/' }));

        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toBe('text/html;charset=utf-8');
    });

    test('problem documents keep the real request path as instance', async () => {
        const res = await render('/downloads/blocked.exe', new StaticFileView(root, { mountPath: '/downloads' }));

        expect(res.status).toBe(403);
        expect(JSON.parse(String(res.body))).toMatchObject({
            status: 403,
            title: 'Forbidden',
            instance: '/downloads/blocked.exe',
        });
    });

    test('direct StaticResourceHandler calls preserve the request path too', async () => {
        const res = await render('/help/missing.txt', async (route) => {
            await new StaticResourceHandler(root).handle(route, 'missing.txt');
        });

        expect(res.status).toBe(404);
        expect(JSON.parse(String(res.body))).toMatchObject({ status: 404, instance: '/help/missing.txt' });
    });
});
