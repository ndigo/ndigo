/**
 */
import '@tsmetadata/polyfill';
import { describe, test, expect } from 'vitest';
import { getSymbolMetadata, metadataMembers } from '../src/metadata';

describe('getSymbolMetadata', () => {
    test('it should return metadata from a class with Symbol.metadata', () => {
        class Sample {}

        const SampleCarrier = Sample as unknown as { [Symbol.metadata]: Record<string, unknown> };
        SampleCarrier[Symbol.metadata] = { key: 'value' };

        expect(getSymbolMetadata(Sample)).toEqual({
            key: 'value',
        });
    });

    test('it should return metadata from an instance via constructor', () => {
        class Sample {}

        const SampleCarrier = Sample as unknown as { [Symbol.metadata]: Record<string, unknown> };
        SampleCarrier[Symbol.metadata] = { key: 'value' };

        const instance = new Sample();

        expect(getSymbolMetadata(instance)).toEqual({
            key: 'value',
        });
    });

    test('it should return empty object for class without metadata', () => {
        class Sample {}

        expect(getSymbolMetadata(Sample)).toEqual({});
    });

    test('it should return empty object for null', () => {
        expect(getSymbolMetadata(null)).toEqual({});
    });

    test('it should return empty object for undefined', () => {
        expect(getSymbolMetadata(undefined)).toEqual({});
    });

    test('it should return empty object for plain object without constructor metadata', () => {
        expect(getSymbolMetadata({})).toEqual({});
    });

    test('it should work with TC39 decorators', () => {
        const decorator =
            (value: string) =>
            (target: Function, context: ClassDecoratorContext): void => {
                context.metadata[value] = true;
            };

        @decorator('flag')
        class Sample {}

        expect(getSymbolMetadata(Sample)).toMatchObject({
            flag: true,
        });
    });
});

describe('metadata inheritance (characterization)', () => {
    /**
     * Applies a class-level marker the way a decorator would.
     */
    function flag(value: string) {
        return (target: Function, context: ClassDecoratorContext): void => {
            context.metadata[value] = true;
        };
    }

    test('a subclass with no decorators reads the base record', () => {
        @flag('base')
        class Base {}
        class Sub extends Base {}

        // The subclass has no own record; the constructor prototype chain
        // resolves `Symbol.metadata` to the base's record.
        expect(Object.hasOwn(Sub, Symbol.metadata)).toBe(false);
        expect(getSymbolMetadata(Sub)).toMatchObject({ base: true });
    });

    test('a decorated subclass reads inherited keys but enumerates only its own', () => {
        @flag('base')
        class Base {}
        @flag('sub')
        class Sub extends Base {}

        // The subclass's own record inherits from the base's record, so a
        // single-key read sees both. `Object.keys` sees own keys only — the
        // gap `metadataMembers` exists to close.
        expect(getSymbolMetadata(Sub)).toMatchObject({ base: true, sub: true });
        expect(Object.keys(getSymbolMetadata(Sub))).toEqual(['sub']);
    });
});

describe('metadataMembers', () => {
    /**
     * A member-level marker applied the way a method decorator would.
     */
    function mark(value: string) {
        return (target: Function, context: ClassMethodDecoratorContext): void => {
            context.metadata[`${value}:${String(context.name)}`] = true;
        };
    }

    test('lists own member declarations', () => {
        class Service {
            @mark('orders:audited')
            first(): void {}

            @mark('orders:audited')
            second(): void {}

            // A different key — must not appear.
            @mark('orders:traced')
            third(): void {}
        }

        expect(metadataMembers(Service, 'orders:audited')).toEqual(['first', 'second']);
    });

    test('merges inherited declarations across the hierarchy', () => {
        class Base {
            @mark('orders:audited')
            first(): void {}
        }
        class Child extends Base {
            @mark('orders:audited')
            second(): void {}
        }
        class GrandChild extends Child {}

        expect(metadataMembers(GrandChild, 'orders:audited')).toEqual(['second', 'first']);
        expect(metadataMembers(new GrandChild(), 'orders:audited')).toEqual(['second', 'first']);
    });

    test('returns an empty list for a class with no declarations', () => {
        class Bare {}

        expect(metadataMembers(Bare, 'orders:audited')).toEqual([]);
        expect(metadataMembers(null, 'orders:audited')).toEqual([]);
    });
});
