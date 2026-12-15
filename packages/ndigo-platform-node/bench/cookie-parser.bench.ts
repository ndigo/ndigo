/**
 * `@ndigo/platform-node` Cookie-header parsing.
 *
 * The request pipeline parses cookies once per request; the split baseline is
 * the minimal work a parser must do, so the resolver's overhead over it is the
 * measurable cost.
 */
import { test } from 'vitest';
import { parseCookies } from '../src/cookie-parser';
import { assertEquivalent, benchName, sink } from '../../../benchmarks/lib/verify';

const retain = sink;

const COOKIES = Array.from({ length: 20 }, (_, index) => `cookie${index}=value${index}`);
const HEADER = COOKIES.join('; ');
const BATCH = 1_000;

function splitBaseline(header: string): number {
    let pairs = 0;
    for (const part of header.split(';')) {
        if (part.indexOf('=') > 0) pairs++;
    }
    return pairs;
}

test('parseCookies — 20 cookies', async ({ bench }) => {
    assertEquivalent('parsed cookie count', Object.keys(parseCookies(HEADER)).length, COOKIES.length);
    await bench.compare(
        bench(benchName('parseCookies', BATCH), () => {
            for (let index = 0; index < BATCH; index++) retain(parseCookies(HEADER));
        }),
        bench(benchName('split baseline', BATCH), () => {
            for (let index = 0; index < BATCH; index++) retain(splitBaseline(HEADER));
        })
    );
});
