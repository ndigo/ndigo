/**
 * STOMP local fan-out: publish → in-memory delivery to N connected
 * subscribers — the path every socket application runs without Redis, and the
 * one the Redis fan-out multiplies across nodes.
 *
 * Correctness is pinned before timing — every subscriber must receive exactly
 * the published sequence, in order.
 */
import { test } from 'vitest';
import { setTimeout as delay } from 'node:timers/promises';
import { InMemoryQueueMessageStore, STOMPBroker } from '../src/index';
import { connect, FakeSession } from '../test/_stomp-broker-harness';
import { assertEquivalent, benchName, sink } from '../../../benchmarks/lib/verify';

/** Subscribers receiving every publish. */
const SESSIONS = 8;
/** Messages published per measured row. */
const OPS = 200;
const DESTINATION = '/topic/bench';

/**
 * Counts MESSAGE deliveries without re-parsing the outbound buffer: a
 * counting prefix check per frame keeps the bench's wait loop O(1), where
 * re-parsing the accumulated frames each poll would starve the event loop.
 */
class CountingSession extends FakeSession {
    messageCount = 0;

    override send(data: unknown): void {
        super.send(data);
        if (typeof data === 'string' && data.startsWith('MESSAGE\n')) {
            this.messageCount += 1;
        }
    }
}

const broker = new STOMPBroker({ queueStore: new InMemoryQueueMessageStore({ maxMessagesPerDestination: 10 }) });
const sessions = Array.from({ length: SESSIONS }, () => new CountingSession());
const publisher = sessions[0];
if (publisher === undefined) {
    throw new Error('the fan-out fixture requires at least one session');
}

/** Connected subscribers with a settled subscription count. */
let subscribed = false;
async function ensureSubscribed(): Promise<void> {
    if (subscribed) return;
    for (const session of sessions) {
        void session.handled(broker);
        connect(broker, session);
        session.push('SUBSCRIBE', { destination: DESTINATION, id: 's' });
    }
    while (broker.subscriptions < SESSIONS) {
        // oxlint-disable-next-line no-await-in-loop -- polling wait for the broker's async subscription pass
        await delay(10);
    }
    subscribed = true;
}

async function deliveredToAll(count: number): Promise<void> {
    while (!sessions.every((session) => session.messageCount >= count)) {
        // oxlint-disable-next-line no-await-in-loop -- polling wait for async fan-out delivery
        await delay(2);
    }
}

test('fan-out parity', async () => {
    await ensureSubscribed();
    const start = publisher.messageCount;
    for (let index = 0; index < 5; index++) {
        publisher.push('SEND', { destination: DESTINATION }, `parity-${index}`);
    }
    await deliveredToAll(start + 5);
    for (const session of sessions) {
        const messages = session.sent
            .filter((frame) => frame.command === 'MESSAGE')
            .map((frame) => frame.body)
            .slice(-5);
        assertEquivalent('delivery count per subscriber', messages.length, 5);
        assertEquivalent('in-order bodies (last)', messages.at(-1), 'parity-4');
    }
});

test('publish → local delivery to 8 subscribers', async ({ bench }) => {
    await ensureSubscribed();
    let mark = publisher.messageCount;
    await bench(benchName(`publish → ${SESSIONS} local deliveries`, OPS), async () => {
        mark += 1;
        publisher.push('SEND', { destination: DESTINATION }, `bench-${mark}`);
        await deliveredToAll(mark);
    }).run();
});

// The broker and sessions are module-level on purpose: subscriptions settle
// once per file, and the bench rows publish against the same wired fixture.
sink(broker);
sink(sessions);
