/**
 * `summarizeArguments`: the one shipped function an interceptor calls to get
 * a JSON-safe, redacted argument summary for an audit record.
 */
import { describe, expect, test } from 'vitest';

import { summarizeArguments, defaultRedactedKeys } from '../src/argument-summary';

describe('summarizeArguments', () => {
    test('passes JSON-safe primitives through and tags the rest', () => {
        const summary = summarizeArguments([
            'plain',
            42,
            true,
            null,
            undefined,
            Number.NaN,
            10n,
            Symbol('tag'),
            () => 'nope',
            new Map([['a', 1]]),
            new Set([1]),
            /x/g,
        ]);
        expect(summary).toEqual([
            'plain',
            42,
            true,
            null,
            '[undefined]',
            'NaN',
            '10',
            'Symbol(tag)',
            '[function]',
            '[map]',
            '[set]',
            '/x/g',
        ]);
        // The summary must never make JSON.stringify throw.
        expect(JSON.parse(JSON.stringify(summary))).toEqual(summary);
    });

    test('redacts credential-bearing keys before their value is read', () => {
        const [body] = summarizeArguments([
            {
                username: 'ada',
                password: 'hunter2',
                accessToken: 'tok_secret',
                nested: { apiKey: 'k', clientId: 'c' },
            },
        ]) as [Record<string, unknown>];
        expect(body['username']).toBe('ada');
        expect(body['password']).toBe('[redacted]');
        expect(body['accessToken']).toBe('[redacted]');
        expect(body['nested']).toEqual({ apiKey: '[redacted]', clientId: 'c' });
    });

    test('a custom redaction grammar replaces the default', () => {
        const [value] = summarizeArguments([{ password: 'p', tenant: 't' }], {
            redactedKeys: /^tenant$/u,
        }) as [Record<string, unknown>];
        expect(value['password']).toBe('p');
        expect(value['tenant']).toBe('[redacted]');
        expect(defaultRedactedKeys.test('password')).toBe(true);
    });

    test('truncates long strings at the cap', () => {
        const [short, long] = summarizeArguments(['abc', 'x'.repeat(50)], { maxLength: 10 }) as [string, string];
        expect(short).toBe('abc');
        expect(long).toBe(`${'x'.repeat(10)}…`);
    });

    test('summarizes errors, dates, and cycles without throwing', () => {
        const failure = new TypeError('bad input');
        const self: Record<string, unknown> = { name: 'self' };
        self['self'] = self;
        const [error, when, cyclic] = summarizeArguments([failure, new Date(0), self]) as [
            { name: string; message: string },
            string,
            Record<string, unknown>,
        ];
        expect(error).toEqual({ name: 'TypeError', message: 'bad input' });
        expect(when).toBe(new Date(0).toISOString());
        expect(cyclic['name']).toBe('self');
        expect(cyclic['self']).toBe('[circular]');
    });

    test('caps traversal depth', () => {
        const deep = { a: { b: { c: { d: { e: 'deep' } } } } };
        const [value] = summarizeArguments([deep], { maxDepth: 3 }) as [Record<string, unknown>];
        expect(value['a']).toEqual({ b: { c: '[max-depth]' } });
    });

    test('class instances summarize by their own enumerable properties', () => {
        class Order {
            readonly id = 'o-1';
            readonly #internal = 'hidden';
            place(): string {
                return `${this.id}:${this.#internal}`;
            }
        }
        const [value] = summarizeArguments([new Order()]) as [Record<string, unknown>];
        expect(value).toEqual({ id: 'o-1' });
    });
});
