/**
 */
import { describe, test, expect } from 'vitest';
import { mergeOwnProperties } from '../src/merge-own';

describe('mergeOwnProperties', () => {
    test('copies own enumerable properties', () => {
        const target = { name: '', age: 0 };
        const result = mergeOwnProperties(target, { name: 'Ada', age: 36 });

        expect(result).toBe(target);
        expect(target).toEqual({ name: 'Ada', age: 36 });
    });

    test('a parsed __proto__ key must not swap the target prototype (SEC-01)', () => {
        class ProfileForm {
            name = '';
        }
        const instance = new ProfileForm();

        mergeOwnProperties(instance, JSON.parse('{"__proto__": {"isAdmin": true}}') as Record<string, unknown>);

        expect((instance as unknown as Record<string, unknown>).isAdmin).toBeUndefined();
        expect(Object.getPrototypeOf(instance)).toBe(ProfileForm.prototype);
        expect(instance).toBeInstanceOf(ProfileForm);
    });

    test('a real own __proto__ key on a null-prototype source is also refused', () => {
        const target: Record<string, unknown> = {};
        const source = Object.create(null) as Record<string, unknown>;
        source['__proto__'] = { isAdmin: true };

        mergeOwnProperties(target, source);

        expect(Object.getPrototypeOf(target)).toBe(Object.prototype);
        expect(target.isAdmin).toBeUndefined();
    });

    test('constructor/prototype keys are refused', () => {
        const target = { name: '' };

        mergeOwnProperties(target, { constructor: 'x', prototype: 'y', name: 'Ada' });

        expect(target.name).toBe('Ada');
        expect((target as Record<string, unknown>).constructor).toBe(Object);
        expect('prototype' in target).toBe(false);
    });

    test('a function-based target keeps its prototype chain', () => {
        const Legacy = function Legacy(this: { email?: string }): void {
            this.email = '';
        } as unknown as { new (): Record<string, unknown>; prototype: Record<string, unknown> };
        Legacy.prototype.greet = () => 'hi';
        const instance = new Legacy();

        mergeOwnProperties(instance, JSON.parse('{"__proto__": {"isAdmin": true}}') as Record<string, unknown>);

        expect((instance as Record<string, unknown>).isAdmin).toBeUndefined();
        expect((new Legacy() as Record<string, unknown>).greet).toBeTypeOf('function');
    });

    test('nested sources are copied shallowly (same contract as Object.assign)', () => {
        const target = { nested: { a: 1 } };

        mergeOwnProperties(target, { nested: { b: 2 } });

        expect(target.nested).toEqual({ b: 2 });
    });

    test('inherited source properties are not copied', () => {
        const target: Record<string, unknown> = {};
        const source = Object.create({ inherited: true }) as Record<string, unknown>;
        source.own = 1;

        mergeOwnProperties(target, source);

        expect(target.own).toBe(1);
        expect(target.inherited).toBeUndefined();
    });
});
