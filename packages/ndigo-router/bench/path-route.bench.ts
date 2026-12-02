/**
 * Route primitive throughput: `PathRoute` construction, pattern matching,
 * and parameter extraction — the operations every navigation and every
 * server dispatch pays for.
 *
 * Correctness is pinned before timing (semantic parity, `benchmarks/lib/verify`).
 */
import { test } from 'vitest';
import { PathRoute } from '../src/path-route';
import { benchName, assertEquivalent, sink } from '../../../benchmarks/lib/verify';

const OPS = 20_000;

const retain = sink;

const routeText = '/users/42';
const patternText = '/users/{id}';

// Semantic parity: construction, matching, and extraction agree.
const constructed = new PathRoute(routeText);
assertEquivalent('PathRoute length', constructed.length, 2);
const matchRoute = new PathRoute(routeText);
assertEquivalent('PathRoute.matches', matchRoute.matches(patternText), true);
assertEquivalent('PathRoute params', matchRoute.resolveParams(patternText)?.id ?? null, '42');

test('construct PathRoute', async ({ bench }) => {
    await bench(benchName(`new PathRoute('${routeText}')`, OPS), () => {
        retain(new PathRoute(routeText));
    }).run();
});

test('match a parameterized pattern', async ({ bench }) => {
    await bench(benchName('PathRoute.matches(/users/{id})', OPS), () => {
        retain(new PathRoute(routeText).matches(patternText));
    }).run();
});

test('read the length getter (PERF-07 watchpoint)', async ({ bench }) => {
    const route = new PathRoute(routeText);
    await bench(benchName('PathRoute.length read', OPS), () => {
        retain(route.length);
    }).run();
});
