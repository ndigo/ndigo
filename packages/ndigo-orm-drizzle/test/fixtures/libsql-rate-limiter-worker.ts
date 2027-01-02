/**
 * Child-process fixture for the `LibSQLRateLimiter` multi-process tests:
 * consumes one policy a fixed number of times against a shared database and
 * prints the decisions as JSON on stdout.
 */
import { LibSQLRateLimiter } from '../../src/libsql-rate-limiter.ts';

const [url, namespace, key, limitRaw, windowMsRaw, countRaw] = process.argv.slice(2);
if (
    url === undefined ||
    namespace === undefined ||
    key === undefined ||
    limitRaw === undefined ||
    windowMsRaw === undefined ||
    countRaw === undefined
) {
    throw new Error('usage: worker <url> <namespace> <key> <limit> <windowMs> <count>');
}

const policy = { limit: Number(limitRaw), windowMs: Number(windowMsRaw) };
const count = Number(countRaw);
const limiter = new LibSQLRateLimiter({ url, namespace, sweepIntervalMs: 0 });
try {
    const results = [];
    for (let index = 0; index < count; index += 1) {
        // oxlint-disable-next-line no-await-in-loop -- each consume must settle before the next attempt
        results.push(await limiter.consume(key, policy));
    }
    process.stdout.write(JSON.stringify(results));
} finally {
    await limiter.destroy();
}
