/**
 */
import { describe, it, expect } from 'vitest';
import { getPath, setPath, isSafeKeypath } from '../src/keypath';
import { KeypathConverter } from '../src/keypath-converter';

describe('getPath', () => {
    it('reads a nested value', () => {
        const obj = { a: { b: { c: 42 } } };
        expect(getPath(['a', 'b', 'c'], obj)).toBe(42);
    });

    it('reads an array index', () => {
        const obj = { items: ['x', 'y', 'z'] };
        expect(getPath(['items', 0], obj)).toBe('x');
        expect(getPath(['items', 2], obj)).toBe('z');
    });

    it('returns undefined for a missing path', () => {
        const obj = { a: { b: 1 } };
        expect(getPath(['a', 'missing'], obj)).toBeUndefined();
        expect(getPath(['nope'], obj)).toBeUndefined();
    });

    it('returns undefined when the walk leaves the object graph', () => {
        const obj = { a: 5 };
        expect(getPath(['a', 'b'], obj)).toBeUndefined();
    });

    it('returns the root for an empty token list', () => {
        const obj = { a: 1 };
        expect(getPath([], obj)).toBe(obj);
    });

    it('works with KeypathConverter output', () => {
        const converter = new KeypathConverter();
        const obj = { items: [{ title: 'first' }] };
        const tokens = converter.convert('items[0].title');
        expect(tokens).not.toBeNull();
        expect(getPath(tokens as ['items', number, 'title'], obj)).toBe('first');
    });
});

describe('setPath', () => {
    it('sets a nested value on a plain object (immutable)', () => {
        const obj = { a: { b: 1 } };
        const next = setPath(['a', 'b'], 2, obj);
        expect(next).toEqual({ a: { b: 2 } });
        expect(next).not.toBe(obj);
        expect(obj).toEqual({ a: { b: 1 } }); // original untouched
    });

    it('creates intermediate objects', () => {
        const obj = {};
        const next = setPath(['a', 'b', 'c'], 7, obj) as { a: { b: { c: number } } };
        expect(next).toEqual({ a: { b: { c: 7 } } });
    });

    it('creates an array when the next token is numeric', () => {
        const obj = {};
        const next = setPath(['items', 0, 'title'], 'first', obj);
        expect(next).toEqual({ items: [{ title: 'first' }] });
    });

    it('sets an array index', () => {
        const obj = { items: ['a', 'b'] };
        const next = setPath(['items', 1], 'B', obj);
        expect(next).toEqual({ items: ['a', 'B'] });
    });

    it('preserves a class instance prototype (mutates in place)', () => {
        class Form {
            email = '';
            address = { street: '' };
        }
        const instance = new Form();
        const result = setPath(['email'], 'a@b.c', instance);
        expect(result).toBe(instance);
        expect(instance.email).toBe('a@b.c');
        expect(instance).toBeInstanceOf(Form);
    });

    it('returns the value for an empty token list', () => {
        const obj = { a: 1 };
        expect(setPath([], 99, obj)).toBe(99);
    });

    it('spreads a null-prototype root into a plain object (existing setPath semantics)', () => {
        const obj = Object.create(null) as Record<string, unknown>;
        obj.a = 1;
        const next = setPath(['a'], 2, obj) as Record<string, unknown>;
        expect(next.a).toBe(2);
        // Spread semantics flatten the null prototype to Object.prototype.
        expect(Object.getPrototypeOf(next)).toBe(Object.prototype);
        expect(obj.a).toBe(1);
    });

    it('round-trips with getPath', () => {
        const obj = {};
        const next = setPath(['x', 'y'], 'v', obj);
        expect(getPath(['x', 'y'], next)).toBe('v');
    });

    describe('unsafe keypaths are refused (SEC-01)', () => {
        class Form {
            email = '';
        }

        it('rejects __proto__ on a class instance without swapping its prototype', () => {
            const instance = new Form();
            const result = setPath(['__proto__', 'polluted'], 'PWNED', instance);
            expect(result).toBe(instance);
            expect((instance as unknown as Record<string, unknown>).polluted).toBeUndefined();
            expect(Object.getPrototypeOf(instance)).toBe(Form.prototype);
            expect(instance).toBeInstanceOf(Form);
        });

        it('rejects constructor.prototype on a class instance (no throw, no mutation)', () => {
            const instance = new Form();
            const result = setPath(['constructor', 'prototype', 'polluted'], 'PWNED', instance);
            expect(result).toBe(instance);
            expect((instance as unknown as Record<string, unknown>).polluted).toBeUndefined();
            expect(Object.getPrototypeOf(instance)).toBe(Form.prototype);
        });

        it('rejects constructor.prototype on a function-based target without replacing its prototype', () => {
            const Legacy = function Legacy(this: { email?: string }): void {
                this.email = '';
            } as unknown as { new (): { email?: string }; prototype: Record<string, unknown> };
            Legacy.prototype.greet = () => 'hi';
            const instance = new Legacy();

            const result = setPath(['constructor', 'prototype', 'polluted'], 'PWNED', instance);

            expect((instance as Record<string, unknown>).polluted).toBeUndefined();
            const next = new Legacy();
            expect((next as Record<string, unknown>).polluted).toBeUndefined();
            expect(typeof (next as Record<string, unknown>).greet).toBe('function');
            expect(result).toBe(instance);
        });

        it('rejects constructor.prototype on a plain object (no throw, no mutation)', () => {
            const obj: Record<string, unknown> = {};
            const result = setPath(['constructor', 'prototype', 'polluted'], 'PWNED', obj);
            expect((Object.prototype as Record<string, unknown>).polluted).toBeUndefined();
            expect(result).toEqual({});
        });

        it('rejects a real own __proto__ key on a null-prototype root', () => {
            const obj = Object.create(null) as Record<string, unknown>;
            obj.a = 1;
            const result = setPath(['__proto__', 'polluted'], 'PWNED', obj);
            expect(result).toBe(obj);
            expect(Object.keys(result as Record<string, unknown>)).toEqual(['a']);
            expect(Object.getPrototypeOf(result as object)).toBeNull();
        });

        it('rejects the unsafe segment at any depth', () => {
            const obj = { deep: { nested: {} } };
            const result = setPath(['deep', 'constructor', 'prototype', 'x'], 1, obj);
            expect(result).toBe(obj);
            expect((obj.deep.nested as Record<string, unknown>).x).toBeUndefined();
            expect(Object.getPrototypeOf(obj.deep.nested)).toBe(Object.prototype);
        });

        it('still writes an ordinary property named like a fragment of the denylist', () => {
            const obj = { constructorName: '' };
            const next = setPath(['constructorName'], 'ok', obj) as typeof obj;
            expect(next.constructorName).toBe('ok');
        });

        it('keeps the immutable-spread contract for the surviving plain-object case', () => {
            const obj = { a: 1 };
            const next = setPath(['a'], 2, obj) as typeof obj;
            expect(next).not.toBe(obj);
            expect(obj.a).toBe(1);
        });
    });

    describe('isSafeKeypath', () => {
        it('accepts ordinary paths and numeric indices', () => {
            expect(isSafeKeypath(['user', 'name'])).toBe(true);
            expect(isSafeKeypath(['items', 0, 'title'])).toBe(true);
            expect(isSafeKeypath([])).toBe(true);
        });

        it('rejects prototype-chain segments and negative indices', () => {
            expect(isSafeKeypath(['__proto__'])).toBe(false);
            expect(isSafeKeypath(['deep', 'prototype'])).toBe(false);
            expect(isSafeKeypath(['constructor', 'prototype'])).toBe(false);
            expect(isSafeKeypath(['items', -1])).toBe(false);
            expect(isSafeKeypath(['items', 1.5])).toBe(false);
        });
    });
});

describe('KeypathConverter grammar', () => {
    const converter = new KeypathConverter();

    it('accepts dotted segments and numeric indices', () => {
        expect(converter.convert('user')).toEqual(['user']);
        expect(converter.convert('user.address.city')).toEqual(['user', 'address', 'city']);
        expect(converter.convert('items[0].title')).toEqual(['items', 0, 'title']);
        expect(converter.convert('a[0][1]')).toEqual(['a', 0, 1]);
    });

    it('accepts identifiers that start with $ or _', () => {
        expect(converter.convert('$schema')).toEqual(['$schema']);
        expect(converter.convert('_meta.value')).toEqual(['_meta', 'value']);
    });

    it('rejects trailing text instead of returning a truncated prefix', () => {
        expect(converter.convert('user-name')).toBeNull();
        expect(converter.convert('a.b-c')).toBeNull();
        expect(converter.convert('a b')).toBeNull();
        expect(converter.convert('a[0]b')).toBeNull();
    });

    it('rejects malformed bracket indices', () => {
        expect(converter.convert('a[]')).toBeNull();
        expect(converter.convert('a[1x]')).toBeNull();
        expect(converter.convert('a[-1]')).toBeNull();
        expect(converter.convert('a[1.5]')).toBeNull();
        expect(converter.convert('a[0')).toBeNull();
        expect(converter.convert('a[999999999999999999999]')).toBeNull();
    });

    it('accepts quoted keys for segments that are not identifiers', () => {
        expect(converter.convert('a["k"]')).toEqual(['a', 'k']);
        expect(converter.convert("a['k']")).toEqual(['a', 'k']);
        expect(converter.convert('a["b.c"]')).toEqual(['a', 'b.c']);
        expect(converter.convert('a["__proto__"]')).toEqual(['a', '__proto__']);
    });

    it('rejects bare bracket keys', () => {
        expect(converter.convert('a[k]')).toBeNull();
    });

    it('rejects malformed quoted keys', () => {
        expect(converter.convert('a["k]')).toBeNull();
        expect(converter.convert('a["k"')).toBeNull();
        expect(converter.convert('a["k"x]')).toBeNull();
    });

    it('rejects empty and malformed keypaths', () => {
        expect(converter.convert('')).toBeNull();
        expect(converter.convert('.a')).toBeNull();
        expect(converter.convert('a.')).toBeNull();
        expect(converter.convert('a..b')).toBeNull();
        expect(converter.convert('1user')).toBeNull();
    });
});
