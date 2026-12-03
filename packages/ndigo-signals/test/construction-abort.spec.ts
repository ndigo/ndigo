/**
 * Construction-abort teardown and bridge stop() idempotence — the resource
 * safety contracts found by the 2026-12 residual review (#944).
 */
import '@tsmetadata/polyfill';
import { describe, expect, it } from 'vitest';
// The decorator specs resolve the metadata polyfill through `@ndigo/core`'s
// annotation module (the same import chain `decorators.spec.ts` uses).
import { getSymbolMetadata } from '@ndigo/core';
import { effect, reactive, signal } from '../src/decorators/index';
import { signal as signalValue } from '../src/index';
import { streamToSignal } from '../src/stream-to-signal';

describe('construction abort with a throwing first effect run', () => {
    it('tears down sibling effects before the constructor rethrows', () => {
        const source = signalValue(0);
        const runs: number[] = [];

        @reactive
        class Broken {
            @signal count = 0;

            @effect track() {
                runs.push(source.value);
                void source.value;
            }

            @effect boom() {
                throw new Error('effect throws on first run');
            }
        }

        expect(() => {
            new Broken();
        }).toThrow(/effect throws on first run/);

        // The healthy sibling was registered during construction; the abort
        // must have disposed it. A write after the failed construction
        // re-runs nothing — the abandoned instance holds no subscriptions.
        const runsBefore = runs.length;
        source.value = 1;
        expect(runs.length).toBe(runsBefore);
    });
});

describe('streamToSignal stop() idempotence', () => {
    it('invokes the iterator return() at most once across repeated stops', () => {
        let returns = 0;
        const iterator: AsyncIterator<number> = {
            next: async () => ({ done: true, value: undefined as never }),
            return: async () => {
                returns += 1;
                return { done: true, value: undefined as never };
            },
        };

        const target = signalValue(0);
        const stop = streamToSignal(
            {
                [Symbol.asyncIterator]: () => iterator,
            },
            target
        );
        stop();
        stop();
        stop();

        expect(returns).toBe(1);
    });
});
