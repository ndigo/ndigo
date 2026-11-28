/**
 * Tests for the decorator-authoring helpers: target guards, metadata
 * accumulation, and method discoverability.
 */
import { describe, test, expect } from 'vitest';
import { appendMetadata, assertDecoratorTarget, makeMethodDiscoverable, prependMetadata } from '../src/annotation-util';

describe('assertDecoratorTarget', () => {
    test('accepts every supported kind', () => {
        expect(() => assertDecoratorTarget({ kind: 'class' }, ['class', 'method'], 'authorized')).not.toThrow();
        expect(() => assertDecoratorTarget({ kind: 'method' }, ['class', 'method'], 'authorized')).not.toThrow();
        expect(() => assertDecoratorTarget({ kind: 'field' }, ['field'], 'column')).not.toThrow();
    });

    test('throws a TypeError naming the decorator and the received kind', () => {
        expect(() => assertDecoratorTarget({ kind: 'accessor' }, ['class', 'method'], 'authorized')).toThrow(TypeError);
        expect(() => assertDecoratorTarget({ kind: 'accessor' }, ['class', 'method'], 'authorized')).toThrow(
            /@authorized can only be applied to a class or method — received 'accessor'/
        );
        expect(() => assertDecoratorTarget({ kind: 'class' }, ['method'], 'retry')).toThrow(
            /@retry can only be applied to a method — received 'class'/
        );
    });

    test('uses the supplied error factory for package-specific error classes', () => {
        class FrameworkError extends Error {}

        expect(() =>
            assertDecoratorTarget({ kind: 'class' }, ['field'], 'property', (message) => new FrameworkError(message))
        ).toThrow(FrameworkError);
    });
});

describe('appendMetadata / prependMetadata', () => {
    test('append adds to the end and returns the new array', () => {
        const metadata: Record<string, unknown> = { 'orm:columns': [{ fieldName: 'id' }] };

        const next = appendMetadata(metadata, 'orm:columns', { fieldName: 'name' });

        expect(next).toEqual([{ fieldName: 'id' }, { fieldName: 'name' }]);
        expect(metadata['orm:columns']).toEqual([{ fieldName: 'id' }, { fieldName: 'name' }]);
    });

    test('prepend adds to the front, so the last declaration reads first', () => {
        const metadata: Record<string, unknown> = { 'config:propertySource': [{ a: 1 }] };

        const next = prependMetadata(metadata, 'config:propertySource', { b: 2 });

        expect(next).toEqual([{ b: 2 }, { a: 1 }]);
        expect(metadata['config:propertySource']).toEqual([{ b: 2 }, { a: 1 }]);
    });

    test('copy-on-write: the previous array is never mutated', () => {
        const original = [{ fieldName: 'id' }];
        const metadata: Record<string, unknown> = { 'orm:columns': original };

        appendMetadata(metadata, 'orm:columns', { fieldName: 'name' });

        expect(original).toEqual([{ fieldName: 'id' }]);
    });

    test('starts a fresh array when the key is absent', () => {
        const metadata: Record<string, unknown> = {};

        expect(appendMetadata(metadata, 'orm:columns', 'id')).toEqual(['id']);
        expect(prependMetadata(metadata, 'auth:roles', 'admin')).toEqual(['admin']);
    });
});

describe('makeMethodDiscoverable', () => {
    test('upgrades a base-declared method to enumerable', () => {
        class Base {
            declared(): void {}
        }
        class Child extends Base {}
        const instance = new Child();

        // Class methods are non-enumerable where they are declared.
        const before = Object.getOwnPropertyDescriptor(Base.prototype, 'declared');
        expect(before?.enumerable).toBe(false);

        makeMethodDiscoverable(instance, 'declared');

        expect(Object.getOwnPropertyDescriptor(Base.prototype, 'declared')?.enumerable).toBe(true);

        const names: string[] = [];
        for (const name in instance) {
            names.push(name);
        }
        expect(names).toContain('declared');
    });

    test('leaves an already-enumerable method untouched', () => {
        class Base {
            enumerated(): void {}
        }
        // Upgrade the method to enumerable before the helper sees it.
        Object.defineProperty(Base.prototype, 'enumerated', { enumerable: true });
        const instance = new Base();
        const before = Object.getOwnPropertyDescriptor(Base.prototype, 'enumerated');

        makeMethodDiscoverable(instance, 'enumerated');

        expect(Object.getOwnPropertyDescriptor(Base.prototype, 'enumerated')).toEqual(before);
    });

    test('stops at the first owner and does not walk past it', () => {
        class Base {
            declared(): void {}
        }
        class Child extends Base {
            // An own override: the upgrade must land here, not on the base.
            declared(): void {}
        }
        const instance = new Child();

        makeMethodDiscoverable(instance, 'declared');

        expect(Object.getOwnPropertyDescriptor(Child.prototype, 'declared')?.enumerable).toBe(true);
        expect(Object.getOwnPropertyDescriptor(Base.prototype, 'declared')?.enumerable).toBe(false);
    });
});
