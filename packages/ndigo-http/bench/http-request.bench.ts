/**
 * `@ndigo/http` per-request client setup.
 *
 * Measures the full `HTTP#request` path with a stub fetch, so the row is the
 * client's own work (settings merge, headers, URL/query preparation, chain
 * build) rather than transport.
 */
import { test } from 'vitest';
import { HTTP } from '../src/http-client';
import { benchName, sink } from '../../../benchmarks/lib/verify';

const retain = sink;

const okFetch = async (): Promise<Response> => new Response('ok', { status: 200 });

test('HTTP.request — plain GET', async ({ bench }) => {
    const client = HTTP.create({ baseURL: 'https://api.example.com/', fetch: okFetch });
    await bench.compare(
        bench(benchName('request', 1), async () => {
            const response = await client.request('/users/42');
            retain(await response.text());
        }),
        bench(benchName('bare fetch', 1), async () => {
            const response = await okFetch();
            retain(await response.text());
        })
    );
});

test('HTTP.request — instance headers and params', async ({ bench }) => {
    const client = HTTP.create({
        baseURL: 'https://api.example.com/',
        fetch: okFetch,
        headers: { authorization: 'Bearer token', accept: 'application/json' },
        params: { version: '2' },
    });
    await bench(benchName('request prepared', 1), async () => {
        const response = await client.request('/users/42', { params: { page: '2' } });
        retain(await response.text());
    }).run();
});
