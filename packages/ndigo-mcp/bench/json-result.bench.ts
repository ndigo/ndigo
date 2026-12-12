/**
 * MCP tool-result JSON rendering: compact (the default) vs pretty.
 *
 * The payload is a representative inspect-style document (nested objects and
 * arrays); both renderings are verified to carry the same data before timing.
 */
import { test } from 'vitest';
import { assertEquivalent, benchName, sink } from '../../../benchmarks/lib/verify';

const retain = sink;

function representative(): unknown {
    return {
        name: 'orders-api',
        version: '1.4.0',
        routes: Array.from({ length: 20 }, (_, index) => ({
            id: `orders.${index}`,
            path: `/api/v1/orders/${index}/items`,
            method: index % 2 === 0 ? 'GET' : 'POST',
            parameters: [
                { name: 'id', in: 'path', required: true, type: 'number' },
                { name: 'page', in: 'query', required: false, type: 'number' },
            ],
            tags: ['orders', 'items'],
        })),
        config: { 'server.port': 8080, 'db.primary': 'analytics', features: { checkout: true } },
    };
}

test('tool result JSON — compact vs pretty', async ({ bench }) => {
    const payload = representative();
    const compact = JSON.stringify(payload);
    const pretty = JSON.stringify(payload, null, 2);
    assertEquivalent('same data', JSON.parse(compact), JSON.parse(pretty));

    await bench.compare(
        bench(benchName('compact (default)', 1), () => retain(JSON.stringify(payload))),
        bench(benchName('pretty (opt-in)', 1), () => retain(JSON.stringify(payload, null, 2)))
    );
});
