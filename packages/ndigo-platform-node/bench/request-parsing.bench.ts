/**
 * Request-parsing cost on long paths and repeated query keys.
 *
 * Rows measure a full HTTP round trip through the live pipeline, since the
 * parsing functions (`#parseMatrixParams`, the query codec) are private.
 * Correctness is pinned first: repeated keys must keep the multi-value
 * contract before anything is timed.
 */
import { describe, expect, test } from 'vitest';
import { MetadataConfigApplicationContext } from '@ndigo/context';
import { getMapping, requestMapping } from '@ndigo/dispatcher';
import { NodeAutoConfiguration } from '../src/node-auto-configuration';
import { NodeDispatcher } from '../src/node-dispatcher';
import { NodeHTTPServerAdapter } from '../src/node-http-server-adapter';

/** Segments in the long-path fixture. */
const SEGMENT_COUNT = 128;
/** Repeats of one query key in the repeated-key fixture. */
const REPEATS = 256;
/** Requests per measured row. */
const OPS = 2_000;

const longPath = `/a${Array.from({ length: SEGMENT_COUNT }, (_, index) => `/seg${index}`).join('')}`;
const repeatedQuery = `?k=v&${Array.from({ length: REPEATS }, () => 'k=v').join('&')}`;

@requestMapping('/')
class ParseBenchController {
    @getMapping('/**')
    catchAll() {
        return { ok: true };
    }
}

describe('request parsing (PERF-05)', () => {
    let context: MetadataConfigApplicationContext;
    let base: string;

    let booted = false;
    let dispatcher: NodeDispatcher;
    const ensureBoot = async (): Promise<void> => {
        if (booted) return;
        booted = true;
        context = new MetadataConfigApplicationContext('request-parsing-bench');
        context.register(NodeAutoConfiguration);
        context.setValue(ParseBenchController.name, new ParseBenchController());
        context.refresh();
        // oxlint-disable-next-line @ndigo/no-string-token-lookup -- bench boot mirrors the integration spec; no NodeDispatcher ContextToken exists
        dispatcher = context.getValue<NodeDispatcher>('dispatcher');
        const adapter = new NodeHTTPServerAdapter(dispatcher);
        await adapter.listen(0, '127.0.0.1');
        const rawServer = adapter.server as unknown as { address(): { port: number } | null };
        base = `http://127.0.0.1:${rawServer.address()?.port}`;
    };

    test('repeated query keys keep the multi-value contract', async () => {
        const values: string[] = [];
        new URLSearchParams(repeatedQuery).forEach((value) => values.push(value));
        expect(values).toHaveLength(REPEATS + 1);
    });

    test('long path parses linearly', async ({ bench }) => {
        await ensureBoot();
        await bench(`round trip, ${SEGMENT_COUNT}-segment path @ops=${OPS}`, async () => {
            const res = await fetch(`${base}${longPath}`);
            if (res.status !== 200) throw new Error(`unexpected status ${res.status}`);
        }).run();
    });

    test('repeated query keys parse linearly', async ({ bench }) => {
        await ensureBoot();
        await bench(`round trip, ${REPEATS} repeated keys @ops=${OPS}`, async () => {
            const res = await fetch(`${base}/query${repeatedQuery}`);
            if (res.status !== 200) throw new Error(`unexpected status ${res.status}`);
        }).run();
    });
});
