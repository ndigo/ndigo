/**
 * Tests for the metadata-only annotation primitives.
 */
import '@tsmetadata/polyfill';
import { describe, test, expect } from 'vitest';
import {
    annotationHandle,
    annotationOf,
    classAnnotation,
    dualAnnotation,
    fieldAnnotation,
    methodAnnotation,
    type DualAnnotationKey,
    type MethodAnnotationKey,
} from '../src/annotation';
import { isAdvisedAnnotationKey } from '../src/annotation-registry';

function methodContext(name: string, metadata: Record<string, unknown> = {}): ClassMethodDecoratorContext {
    return { kind: 'method', name, metadata } as unknown as ClassMethodDecoratorContext;
}

function classContext(metadata: Record<string, unknown> = {}): ClassDecoratorContext {
    return { kind: 'class', name: 'Service', metadata } as unknown as ClassDecoratorContext;
}

function fieldContext(name: string, metadata: Record<string, unknown> = {}): ClassFieldDecoratorContext {
    return { kind: 'field', name, metadata } as unknown as ClassFieldDecoratorContext;
}

/**
 * Applies a method key's decorator the way the compiler would.
 *
 * @param key - The method annotation handle.
 * @param value - The value to record.
 * @param target - The method being decorated.
 * @param name - The method name.
 * @returns The returned method and the metadata it recorded.
 */
function applyMethod<T>(
    key: MethodAnnotationKey<T>,
    value: T,
    target: (this: unknown) => unknown,
    name: string
): { returned: unknown; metadata: Record<string, unknown> } {
    const metadata: Record<string, unknown> = {};
    const returned = key(value)(target, methodContext(name, metadata));
    return { returned, metadata };
}

describe('methodAnnotation', () => {
    const audited = methodAnnotation<{ action: string }>('orders:audited');

    test('records the value under the qualified key and returns the method unchanged', () => {
        const original = function submit(): string {
            return 'submitted';
        };

        const { returned, metadata } = applyMethod(audited, { action: 'order.submit' }, original, 'submit');

        expect(returned).toBe(original);
        expect(metadata['orders:audited:submit']).toEqual({ action: 'order.submit' });
    });

    test('reads the value from the class and from an instance', () => {
        class Service {
            @audited({ action: 'order.submit' })
            submit(): string {
                return 'submitted';
            }
        }

        expect(annotationOf(Service, audited, 'submit')).toEqual({ action: 'order.submit' });
        expect(annotationOf(new Service(), audited, 'submit')).toEqual({ action: 'order.submit' });
    });

    test('inherited declarations resolve, nearest declaration wins', () => {
        class Base {
            @audited({ action: 'base' })
            run(): void {}
        }

        class Child extends Base {}

        class Override extends Base {
            @audited({ action: 'override' })
            override run(): void {}
        }

        expect(annotationOf(Child, audited, 'run')).toEqual({ action: 'base' });
        expect(annotationOf(Override, audited, 'run')).toEqual({ action: 'override' });
    });

    test('returns undefined for an unannotated member', () => {
        class Service {
            other(): void {}
        }

        expect(annotationOf(Service, audited, 'other')).toBeUndefined();
        expect(annotationOf(Service, audited, 'missing')).toBeUndefined();
    });

    test('rejects a class target', () => {
        // The handle is typed for methods, so a class target is a type error;
        // the runtime check is what a JavaScript caller or a cast reaches.
        const asClassDecorator = audited({ action: 'x' }) as unknown as (
            target: unknown,
            context: ClassDecoratorContext
        ) => void;

        expect(() => asClassDecorator(class {}, classContext())).toThrow(TypeError);
    });
});

describe('classAnnotation', () => {
    const audited = classAnnotation<{ action: string }>('orders:audited');

    test('records the value under the class key', () => {
        const metadata: Record<string, unknown> = {};
        audited({ action: 'class-wide' })(class Service {}, classContext(metadata));

        expect(metadata['orders:audited']).toEqual({ action: 'class-wide' });
    });

    test('reads the class-level value without a member', () => {
        @audited({ action: 'class-wide' })
        class Service {
            run(): void {}
        }

        expect(annotationOf(Service, audited)).toEqual({ action: 'class-wide' });
        expect(annotationOf(new Service(), audited)).toEqual({ action: 'class-wide' });
    });

    test('a class-level key does not leak into member reads', () => {
        @audited({ action: 'class-wide' })
        class Service {
            run(): void {}
        }

        // Deliberate: `annotationOf` with a member is the *member* read. The
        // class-level fallback belongs to the advice-facing reader
        // (`MethodDescriptor.annotation`), which applies it so a blanket
        // annotation covers every method — matching how `@authenticated` is
        // read by the route guards.
        expect(annotationOf(Service, audited, 'run')).toBeUndefined();
        expect(annotationOf(Service, audited)).toEqual({ action: 'class-wide' });
    });

    test('rejects a method target', () => {
        const asMethodDecorator = audited({ action: 'x' }) as unknown as (
            target: unknown,
            context: ClassMethodDecoratorContext
        ) => void;

        expect(() => asMethodDecorator(function run() {}, methodContext('run'))).toThrow(TypeError);
    });
});

describe('annotation keys', () => {
    test('exposes the qualified key and the unqualified name', () => {
        const key = methodAnnotation('resilience:retry');

        expect(key.key).toBe('resilience:retry');
        expect(key.name).toBe('retry');
    });

    test.each(['retry', 'resilience:', ':retry', 'a:b:c', ''])('rejects malformed name %j', (name) => {
        expect(() => methodAnnotation(name)).toThrow(TypeError);
        expect(() => classAnnotation(name)).toThrow(TypeError);
        expect(() => fieldAnnotation(name)).toThrow(TypeError);
        expect(() => dualAnnotation(name)).toThrow(TypeError);
        expect(() => annotationHandle(name)).toThrow(TypeError);
    });
});

describe('the handle read/write surface', () => {
    const audited = methodAnnotation<{ action: string }>('orders:audited');

    test('of and has read the class and its instances', () => {
        class Service {
            @audited({ action: 'order.submit' })
            submit(): string {
                return 'submitted';
            }
        }

        expect(audited.has(Service, 'submit')).toBe(true);
        expect(audited.has(new Service(), 'submit')).toBe(true);
        expect(audited.of(Service, 'submit')).toEqual({ action: 'order.submit' });
        expect(audited.has(Service, 'other')).toBe(false);
        expect(audited.of(Service, 'other')).toBeUndefined();
    });

    test('has reports presence even when the annotation value is undefined', () => {
        const optional = methodAnnotation<string | undefined>('orders:optional');
        class Service {
            @optional(undefined)
            submit(): void {}
        }

        expect(optional.has(Service, 'submit')).toBe(true);
        expect(optional.of(Service, 'submit')).toBeUndefined();
        expect(optional.has(Service, 'other')).toBe(false);
    });

    test('of resolves inherited declarations', () => {
        class Base {
            @audited({ action: 'base' })
            run(): void {}
        }
        class Child extends Base {}

        expect(audited.has(Child, 'run')).toBe(true);
        expect(audited.of(Child, 'run')).toEqual({ action: 'base' });
    });

    test('members lists declarations across the hierarchy', () => {
        class Base {
            @audited({ action: 'first' })
            first(): void {}

            @audited({ action: 'second' })
            second(): void {}
        }
        class Child extends Base {
            @audited({ action: 'third' })
            third(): void {}
        }

        expect(audited.members(Child)).toEqual(['third', 'first', 'second']);
        expect(audited.members(Base)).toEqual(['first', 'second']);
    });

    test('define creates the record a bare class never had', () => {
        class Bare {}

        audited.define(Bare, { action: 'manual' }, 'submit');

        expect(audited.has(Bare, 'submit')).toBe(true);
        expect(audited.of(Bare, 'submit')).toEqual({ action: 'manual' });
    });

    test('define writes a class-level value without a member', () => {
        class Bare {}

        audited.define(Bare, { action: 'class-wide' });

        expect(audited.of(Bare)).toEqual({ action: 'class-wide' });
        // The class-level key must not leak into a member read.
        expect(audited.of(Bare, 'submit')).toBeUndefined();
    });

    test('delete removes the nearest own declaration', () => {
        class Base {
            @audited({ action: 'base' })
            run(): void {}
        }
        class Override extends Base {
            @audited({ action: 'override' })
            override run(): void {}
        }
        class Child extends Base {}

        expect(audited.delete(Override, 'run')).toBe(true);
        // The subclass's declaration is gone; the base's now applies —
        // reads always resolve the nearest surviving declaration.
        expect(audited.of(Override, 'run')).toEqual({ action: 'base' });
        expect(audited.has(Base, 'run')).toBe(true);

        // Deleting through a subclass reaches the base's own key.
        expect(audited.delete(Child, 'run')).toBe(true);
        expect(audited.has(Base, 'run')).toBe(false);
    });

    test('delete returns false when nothing carries the declaration', () => {
        class Bare {}

        expect(audited.delete(Bare, 'run')).toBe(false);
        expect(audited.delete(Bare)).toBe(false);
    });
});

describe('fieldAnnotation', () => {
    const bound = fieldAnnotation<string>('config:property');

    test('records the value under the field key', () => {
        const metadata: Record<string, unknown> = {};
        bound('server.port')(undefined, fieldContext('port', metadata));

        expect(metadata['config:property:port']).toBe('server.port');
    });

    test('reads the value from the class and an instance', () => {
        class AppConfig {
            // The initializer is untouched — the annotation only records.
            @bound('server.port')
            port = 8080;
        }

        expect(bound.of(AppConfig, 'port')).toBe('server.port');
        expect(bound.of(new AppConfig(), 'port')).toBe('server.port');
    });

    test('members lists the annotated fields, including inherited ones', () => {
        class Base {
            @bound('server.host')
            host = 'localhost';
        }
        class AppConfig extends Base {
            @bound('server.port')
            port = 8080;
        }

        expect(bound.members(AppConfig)).toEqual(['port', 'host']);
    });

    test('rejects a method target', () => {
        const asMethodDecorator = bound('x') as unknown as (
            target: unknown,
            context: ClassMethodDecoratorContext
        ) => void;

        expect(() => asMethodDecorator(function run() {}, methodContext('run'))).toThrow(TypeError);
        expect(() => asMethodDecorator(function run() {}, methodContext('run'))).toThrow(
            /can only be applied to a field/
        );
    });
});

describe('dualAnnotation', () => {
    const flagged: DualAnnotationKey<string> = dualAnnotation<string>('flags:feature');

    test('the class form writes the bare key', () => {
        const metadata: Record<string, unknown> = {};
        flagged('checkout')(class Checkout {}, classContext(metadata));

        expect(metadata['flags:feature']).toBe('checkout');
    });

    test('the method form writes the member key', () => {
        const metadata: Record<string, unknown> = {};
        flagged('express')(function express() {}, methodContext('express', metadata));

        expect(metadata['flags:feature:express']).toBe('express');
    });

    test('a class on a base covers methods read from a subclass', () => {
        @flagged('checkout')
        class Base {}
        class Child extends Base {}

        expect(flagged.has(Child)).toBe(true);
        expect(flagged.of(Child)).toBe('checkout');
        expect(flagged.of(new Child())).toBe('checkout');
    });

    test('rejects a field target', () => {
        const asFieldDecorator = flagged('x') as unknown as (
            target: undefined,
            context: ClassFieldDecoratorContext
        ) => void;

        expect(() => asFieldDecorator(undefined, fieldContext('port'))).toThrow(TypeError);
        expect(() => asFieldDecorator(undefined, fieldContext('port'))).toThrow(
            /can only be applied to a class or method/
        );
    });
});

describe('annotationHandle', () => {
    const sources = annotationHandle<Array<Record<string, string>>>('config:propertySource');

    test('carries the key identity but no decorator factory', () => {
        expect(sources.key).toBe('config:propertySource');
        expect(sources.name).toBe('propertySource');
        // A handle without a factory is not callable — decoration goes through
        // a writer handle or `define`.
        expect(typeof sources).not.toBe('function');
    });

    test('define and of round-trip, creating the record when absent', () => {
        class AppConfig {}

        sources.define(AppConfig, [{ 'server.port': '8080' }]);

        expect(sources.of(AppConfig)).toEqual([{ 'server.port': '8080' }]);
        expect(sources.has(new AppConfig())).toBe(true);
    });

    test('delete clears the declaration', () => {
        class AppConfig {}

        sources.define(AppConfig, [{ 'server.port': '8080' }]);
        expect(sources.delete(AppConfig)).toBe(true);
        expect(sources.has(AppConfig)).toBe(false);
    });
});

describe('the advised marker', () => {
    test('defaults to advised', () => {
        const audited = methodAnnotation<{ action: string }>('markers:audited');
        const sources = annotationHandle<string>('markers:sources');

        expect(isAdvisedAnnotationKey(audited.key)).toBe(true);
        expect(isAdvisedAnnotationKey(sources.key)).toBe(true);
    });

    test('opts a key out of the diagnostic, through every factory', () => {
        const scanned = methodAnnotation<true>('markers:scannedMethod', { advised: false });
        const marker = classAnnotation<true>('markers:scannedClass', { advised: false });
        const bound = fieldAnnotation<true>('markers:scannedField', { advised: false });
        const either = dualAnnotation<true>('markers:scannedDual', { advised: false });
        const reader = annotationHandle<true>('markers:scannedHandle', { advised: false });

        for (const key of [scanned.key, marker.key, bound.key, either.key, reader.key]) {
            expect(isAdvisedAnnotationKey(key)).toBe(false);
        }
    });

    test('the opt-out is sticky — a later default declaration cannot re-arm it', () => {
        const first = methodAnnotation<true>('markers:sticky', { advised: false });
        methodAnnotation<true>('markers:sticky');

        expect(isAdvisedAnnotationKey(first.key)).toBe(false);
    });
});
