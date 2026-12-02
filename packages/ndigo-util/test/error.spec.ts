/**
 */
import { describe, test, expect } from 'vitest';
import { runInNewContext } from 'node:vm';
import { getErrorChain, getErrorMessage, isError, toError } from '@ndigo/util';

describe('getErrorChain', function () {
    test('returns a single error message unchanged', function () {
        expect(getErrorChain(new Error('boom'))).toBe('boom');
    });

    test('joins nested causes outermost first', function () {
        const error = new Error('outer', {
            cause: new Error('inner', { cause: new Error('root') }),
        });
        expect(getErrorChain(error)).toBe('outer: inner: root');
    });

    test('includes a non-Error cause', function () {
        expect(getErrorChain(new Error('outer', { cause: 'inner' }))).toBe('outer: inner');
    });

    test('stops on a self-referential cause', function () {
        const error = new Error('loop');
        error.cause = error;
        expect(getErrorChain(error)).toBe('loop');
    });

    test('keeps the single-value behavior of getErrorMessage', function () {
        expect(getErrorChain(undefined)).toBe('undefined');
        expect(getErrorChain(null)).toBe('null');
        expect(getErrorChain('plain')).toBe('plain');
    });
});

describe('getErrorMessage', function () {
    test('returns the message of an Error instance', function () {
        expect(getErrorMessage(new Error('boom'))).toBe('boom');
    });

    test('returns the message of an Error subclass', function () {
        class CustomError extends Error {}
        expect(getErrorMessage(new CustomError('custom'))).toBe('custom');
    });

    test('returns an empty string for an Error without a message', function () {
        expect(getErrorMessage(new Error())).toBe('');
    });

    test('stringifies a thrown string', function () {
        expect(getErrorMessage('plain')).toBe('plain');
    });

    test('stringifies null and undefined', function () {
        expect(getErrorMessage(null)).toBe('null');
        expect(getErrorMessage(undefined)).toBe('undefined');
    });

    test('stringifies non-Error thrown values', function () {
        expect(getErrorMessage(42)).toBe('42');
        expect(getErrorMessage(Symbol('sym'))).toBe('Symbol(sym)');
        expect(getErrorMessage({ message: 'not an Error' })).toBe('[object Object]');
    });
});

describe('toError', function () {
    test('returns the same Error instance', function () {
        const err = new Error('boom');
        expect(toError(err)).toBe(err);
    });

    test('returns the same Error subclass instance', function () {
        class CustomError extends Error {}
        const err = new CustomError('custom');
        expect(toError(err)).toBe(err);
    });

    test('wraps a thrown string', function () {
        const result = toError('plain');
        expect(result).toBeInstanceOf(Error);
        expect(result.message).toBe('plain');
    });

    test('wraps null and undefined', function () {
        expect(toError(null).message).toBe('null');
        expect(toError(undefined).message).toBe('undefined');
    });

    test('wraps non-Error thrown values', function () {
        expect(toError(42).message).toBe('42');
        expect(toError({ message: 'not an Error' }).message).toBe('[object Object]');
    });
});

describe('isError', () => {
    // Cross-realm errors are the reason the brand check exists: a value from a
    // worker, VM, or child process fails `instanceof Error` here.
    test('recognises a cross-realm error that instanceof rejects', () => {
        const foreign = runInNewContext('new Error("foreign")') as Error;

        expect(foreign instanceof Error).toBe(false);
        expect(isError(foreign)).toBe(true);
    });

    test('recognises native errors and subclasses', () => {
        expect(isError(new Error('native'))).toBe(true);
        expect(isError(new TypeError('typed'))).toBe(true);
    });

    test('rejects non-error throws and error-shaped objects', () => {
        expect(isError('message')).toBe(false);
        expect(isError({ message: 'shaped' })).toBe(false);
        // `Object.create(Error.prototype)` is not a branded Error.
        expect(isError(Object.create(Error.prototype))).toBe(false);
    });
});
