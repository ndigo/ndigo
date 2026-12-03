/**
 * Entry point for `@ndigo/signals/decorators` — the decorator API over the
 * re-exported signals engine. The implementation lives here (not in an
 * internal file) so the published API reference documents the decorators:
 * the reference builder excludes `_*` modules, and a module that only
 * re-exports from one documents nothing.
 */
import {
    signal as _signal,
    computed as _computed,
    effect as _effect,
    type Signal,
    type ReadonlySignal,
} from '@preact/signals-core';
import {
    annotationHandle,
    assertDecoratorTarget,
    classAnnotation,
    fieldAnnotation,
    IllegalStateError,
    methodAnnotation,
    writeMetadata,
} from '@ndigo/core';

// ── Declaration metadata ─────────────────────────────────────────────────────
//
// The decorators execute per instance (signals, effects, accessors), but they
// also *declare* which members are reactive in the class's metadata record.
// The declaration is what tooling reads — inspect, devtools, a
// missing-`@reactive` check — without importing this package; the values stay
// per instance, in the pending slot and the registries above. `@computed`
// writes through `writeMetadata` because getter contexts have no annotation
// factory yet.
const signalSpec = fieldAnnotation<true>('signals:signal', { advised: false }),
    computedSpec = annotationHandle<true>('signals:computed', { advised: false }),
    effectSpec = methodAnnotation<true>('signals:effect', { advised: false }),
    reactiveSpec = classAnnotation<true>('signals:reactive', { advised: false });

/** Own-class marker a second `@reactive` application trips on. */
const REACTIVE_MARKER = Symbol.for('ndigo.signals.reactive');

// ── Runtime registries ───────────────────────────────────────────────────────
//
// These outlive construction: they answer "which signals does this instance
// have" for the whole instance lifetime, so they stay invisible WeakMaps. They
// are registries, not a handoff.
const signalMap = new WeakMap<object, Map<string | symbol, Signal>>();
const computedMap = new WeakMap<object, Map<string | symbol, ReadonlySignal>>();
const effectDisposers = new WeakMap<object, Array<() => void>>();

// The instance's teardown, kept out of the destroy/dispose wrappers so any
// wrapper (base class or @reactive subclass) still finds it, and so it runs at
// most once. See installLifecycleMethod.
const cleanupMap = new WeakMap<object, () => void>();

/** The reserved teardown method names that \@reactive installs. */
type LifecycleMethod = 'destroy' | 'dispose';

// ── Construction handoff ─────────────────────────────────────────────────────
//
// `@signal` and `@effect` run before the instance can carry a signal, and
// `@reactive` runs at the end of the constructor to install the accessors. The
// value has to cross that gap, and it cannot cross in `Symbol.metadata`: that
// record is per class, while the initial value is per instance.
//
// So the handoff lives on the instance itself, under a registered symbol, and
// is deleted once activated. `Symbol.for` keeps one slot even if the package is
// loaded twice (bundler duplication), and a non-enumerable property keeps it out
// of enumeration and serialization. A `WeakMap` would hide it more thoroughly,
// at the cost of the framework stashing state the instance cannot see.
const PENDING = Symbol.for('ndigo.signals.pending');

/** The construction-time state `@reactive` drains. */
interface PendingActivation {
    /** Field name to the initial value its initializer produced. */
    signals?: Map<string | symbol, unknown>;
    /** Bound `@effect` methods, in declaration order. */
    effects?: Array<() => void>;
}

/**
 * Returns the instance's pending-activation slot, creating it on first use.
 *
 * @param instance - The instance under construction.
 * @returns The mutable slot; deleted by `@reactive` once drained.
 */
function pendingOf(instance: object): PendingActivation {
    const carrier = instance as { [PENDING]?: PendingActivation };
    const existing = carrier[PENDING];
    if (existing !== undefined) {
        return existing;
    }

    const created: PendingActivation = {};
    Object.defineProperty(instance, PENDING, {
        value: created,
        enumerable: false,
        configurable: true,
        writable: true,
    });
    return created;
}

/**
 * Reads the instance's pending slot without creating one.
 *
 * @param instance - Any object.
 * @returns The slot, or `undefined` when nothing is pending.
 */
function readPending(instance: object): PendingActivation | undefined {
    return (instance as { [PENDING]?: PendingActivation })[PENDING];
}

// Explains the two ways `@signal`/`@effect` metadata can stay pending: the
// declaring class lacks `@reactive`, or the member is declared in a subclass of
// a `@reactive` class (activation happens before subclass initializers run).
const REACTIVATION_HINT =
    'either the class is missing the @reactive class decorator, or the member is declared on a subclass ' +
    'of a @reactive class — decorators are not inherited, so every class that declares @signal/@effect ' +
    'members needs its own @reactive decorator.';

/**
 * Runs `instance`'s registered teardown at most once. The map entry is deleted
 * *before* the teardown runs, so a throwing disposer cannot make a later
/**
/**
 * Runs the instance's teardown (effect disposal + registry removal) exactly
 * once: `destroy()`/`dispose()` re-run it (or a concurrent one double-run it),
 * and the construction-abort path (a throwing first effect run) invokes it
 * directly — the entries are removed before the disposers fire, so a repeated
 * call is a no-op.
 */
function runCleanup(instance: object): void {
    const disposers = effectDisposers.get(instance);
    if (disposers) {
        for (const d of disposers) {
            try {
                d();
            } catch {
                /* ignore */
            }
        }
        effectDisposers.delete(instance);
    }
    signalMap.delete(instance);
    computedMap.delete(instance);
    cleanupMap.delete(instance);
}

/**
 * Installs (or re-points) the `destroy`/`dispose` wrapper on `instance`.
 *
 * The wrapper is *defined*, never assigned: a getter-only accessor inherited
 * from the prototype would make a plain assignment throw during construction,
 * while `Object.defineProperty` shadows it with an own data property instead.
 * It is non-enumerable so it stays invisible to enumeration/`JSON`, like the
 * prototype methods it replaces. The prior method (if any) is chained after
 * teardown, so a subclass `destroy` field/method keeps running.
 *
 * Guard: an own non-configurable property cannot be redefined — redefining it
 * would throw mid-construction — so it is left untouched.
 */
function installLifecycleMethod(instance: object, name: LifecycleMethod): void {
    const descriptor = Object.getOwnPropertyDescriptor(instance, name);
    if (descriptor !== undefined && !descriptor.configurable) {
        return;
    }

    // Resolve the method the wrapper chains into. An own data property is read
    // from its descriptor; anything else (including a getter-only accessor) is
    // read defensively so a throwing getter cannot break construction.
    let previous: unknown;
    if (descriptor !== undefined && 'value' in descriptor) {
        previous = descriptor.value;
    } else {
        try {
            previous = (instance as Record<string, unknown>)[name];
        } catch {
            previous = undefined;
        }
    }

    Object.defineProperty(instance, name, {
        value: function (this: object, ...args: unknown[]): unknown {
            runCleanup(instance);
            return typeof previous === 'function'
                ? (previous as (...callArgs: unknown[]) => unknown).apply(this, args)
                : undefined;
        },
        writable: true,
        enumerable: false,
        configurable: true,
    });
}

/**
 * Installs the lexical-disposal twin (`Symbol.dispose`) of the `destroy` /
 * `dispose` wrappers: `using c = new Counter()` releases the instance's
 * effects and signals at scope exit. Same teardown, same one-shot guard —
 * `runCleanup` deletes the map entry before running, so `using` and a
 * `destroy()` call never double-dispose.
 *
 * A pre-existing symbol method is chained after teardown, like the named
 * lifecycle methods.
 */
function installDisposableMethod(instance: object): void {
    const previous = (instance as Partial<Record<symbol, unknown>>)[Symbol.dispose];

    Object.defineProperty(instance, Symbol.dispose, {
        value: function (this: object): void {
            runCleanup(instance);
            if (typeof previous === 'function') {
                (previous as () => void).apply(this);
            }
        },
        writable: true,
        enumerable: false,
        configurable: true,
    });
}

/**
 * Returns the backing `Signal` for a `@signal` field activated by `@reactive`,
 * or `undefined` when the field has no backing signal.
 *
 * Throws when the instance still carries pending `@signal`/`@effect` metadata:
 * the declaring class is missing the `@reactive` class decorator, or the member
 * was declared on a subclass of a `@reactive` class — `@reactive` only
 * activates members declared in its own class.
 *
 * @example
 * ```ts
 * @reactive
 * class Counter {
 *     @signal count = 0;
 * }
 * const c = new Counter();
 * const sig = getSignal<number>(c, 'count');
 * console.log(sig?.value); // 0
 * ```
 *
 * @param instance - The instance holding (or missing) the activated signal.
 * @param field - The decorated field name.
 * @returns The backing `Signal`, or `undefined` when the field has none.
 */
export function getSignal<T>(instance: object, field: string): Signal<T> | undefined {
    // Anti-pattern detection (A2): a @signal/@effect field registered without
    // the @reactive class decorator is silently inert — the decorators store
    // pending metadata that never activates. Fail loudly instead of returning
    // undefined with a "working" appearance.
    const ctorName = (instance as object).constructor?.name || 'object';
    const pending = readPending(instance);
    const pendingSignals = pending?.signals;
    if (pendingSignals !== undefined && pendingSignals.size > 0) {
        const names = [...pendingSignals.keys()].join(', ');
        throw new IllegalStateError(
            pendingSignals.has(field)
                ? `@signal '${field}' is pending on an instance of ${ctorName} but was never activated — ${REACTIVATION_HINT}`
                : `@signal/@effect fields (${names}) are pending on an instance of ${ctorName} but were never activated — ${REACTIVATION_HINT}`
        );
    }
    const effectsPending = pending?.effects;
    if (effectsPending !== undefined && effectsPending.length > 0) {
        throw new IllegalStateError(
            `@effect methods (${effectsPending.length}) are pending on an instance of ${ctorName} but were ` +
                `never activated — ${REACTIVATION_HINT}`
        );
    }
    return signalMap.get(instance)?.get(field) as Signal<T> | undefined;
}

// ── @signal ──────────────────────────────────────────────────────────────────

/**
 * Class field decorator that wraps the field with a reactive signal.
 *
 * Declares `signals:signal:<field>` on the class metadata record, so tooling
 * can discover the signal without importing this package. Requires the
 * `@reactive` class decorator on the class that declares the
 * field. Decorators are not inherited: a `@signal` field declared in a
 * subclass of a `@reactive` class stays a plain property — and `getSignal`
 * throws — unless the subclass is decorated with `@reactive` as well.
 *
 * @param _target - Undefined for a field decorator; the initializer runs per
 *   instance.
 * @param context - The field decorator context.
 * @returns An initializer that stages the field's initial value for
 *   `@reactive`.
 *
 * @example
 * ```ts
 * @reactive
 * class Counter {
 *     @signal count = 0;
 * }
 * const c = new Counter();
 * c.count = 5;          // updates the backing signal
 * console.log(c.count); // 5
 * ```
 */
export function signal<T extends object, V>(
    _target: undefined,
    context: ClassFieldDecoratorContext<T, V>
): (this: T, initialValue: V) => V {
    signalSpec(true)(_target, context);
    const fieldName = context.name as string;

    return function (this: T, initialValue: V): V {
        const pending = pendingOf(this);
        (pending.signals ??= new Map()).set(fieldName, initialValue);
        return initialValue;
    };
}

// ── @computed ────────────────────────────────────────────────────────────────

/**
 * Getter decorator that wraps the getter with a memoized computed signal.
 *
 * Declares `signals:computed:<getter>` on the class metadata record.
 *
 * @param target - The getter to memoize.
 * @param context - The getter decorator context.
 * @returns The replacement getter, backed by a memoized computed signal.
 *
 * @example
 * ```ts
 * @reactive
 * class Counter {
 *     @signal count = 2;
 *     @computed get doubled() { return this.count * 2; }
 * }
 * const c = new Counter();
 * console.log(c.doubled); // 4
 * c.count = 3;
 * console.log(c.doubled); // 6
 * ```
 */
export function computed<T>(target: () => T, context: ClassGetterDecoratorContext<object, T>): () => T {
    assertDecoratorTarget(context, ['getter'], 'computed');
    writeMetadata(context.metadata, `${computedSpec.key}:${String(context.name)}`, true);
    const fieldName = context.name;

    return function (this: object): T {
        let map = computedMap.get(this);
        if (!map) {
            map = new Map();
            computedMap.set(this, map);
        }

        let sig = map.get(fieldName);
        if (!sig) {
            sig = _computed<T>(() => target.call(this));
            map.set(fieldName, sig);
        }
        return sig.value;
    };
}

// ── @effect ──────────────────────────────────────────────────────────────────

/**
 * Method decorator that wraps the method with a reactive effect.
 *
 * Declares `signals:effect:<method>` on the class metadata record. Requires
 * the `@reactive` class decorator on the class that declares the
 * method. Decorators are not inherited: an `@effect` method declared in a
 * subclass of a `@reactive` class never runs unless the subclass is decorated
 * with `@reactive` as well.
 *
 * @param target - The method to run as a reactive effect.
 * @param context - The method decorator context.
 * @returns Nothing; the method is untouched and queued for `@reactive`.
 *
 * @example
 * ```ts
 * @reactive
 * class Counter {
 *     @signal count = 0;
 *     @effect log() { console.log('count is', this.count); }
 * }
 * const c = new Counter(); // logs "count is 0"
 * c.count = 1;             // logs "count is 1"
 * ```
 */
export function effect(target: (...args: unknown[]) => void, context: ClassMethodDecoratorContext<object>): void {
    // The primitive types its context against the unparameterized class; the
    // runtime decorator contract is identical, so the assertion stays at the
    // declaration boundary.
    effectSpec(true)(target, context as ClassMethodDecoratorContext);
    // Store the method reference for @reactive to process
    context.addInitializer(function (this: object): void {
        const pending = pendingOf(this);
        (pending.effects ??= []).push(target.bind(this));
    });
}

// ── @reactive ────────────────────────────────────────────────────────────────

/**
 * Class decorator that activates the `@signal` and `@effect` members declared
 * on the decorated class, declaring `signals:reactive` on the class metadata
 * record.
 *
 * This decorator processes the signal/effect metadata stored by the
 * `@signal`, `@effect`, and `@computed` decorators. It creates the
 * signals, installs getter/setters, and wires up effects.
 *
 * Activation runs at the end of the decorated class's construction — before
 * subclass field initializers — so reactive members declared in subclasses are
 * not activated. Apply `@reactive` to every class in the hierarchy that
 * declares `@signal`/`@effect` members:
 *
 * ```ts
 * class Counter {
 *     @signal count = 0;
 *     @computed get doubled() { return this.count * 2; }
 *     @effect log() { console.log(this.count); }
 * }
 *
 * class NamedCounter extends Counter {
 *     @signal label = 'unnamed';
 * }
 * ```
 *
 * **Decorator order.** `@reactive` returns a subclass, so it must be the
 * innermost class decorator — written closest to the class. It then runs
 * before every outer class decorator, which receives the activated subclass;
 * a decorator applied before `@reactive` captures the undecorated class
 * instead (`@tagMapping` would define the custom element with it). Applying
 * `@reactive` twice to one class throws, because each application wraps
 * construction again.
 *
 * @param target - The class constructor to activate.
 * @param context - The class decorator context.
 * @returns The activated subclass, named after `target`.
 *
 * @example
 * ```ts
 * import { computed, reactive, signal } from '@ndigo/signals/decorators';
 *
 * @reactive
 * class Counter {
 *     @signal count = 0;
 *
 *     @computed
 *     get doubled(): number {
 *         return this.count * 2;
 *     }
 * }
 *
 * const counter = new Counter();
 * counter.count = 2;
 *
 * console.log(counter.doubled); // 4
 * ```
 */
export function reactive<T extends new (...args: unknown[]) => object>(
    target: T,
    context: ClassDecoratorContext<T>
): T {
    if (Object.hasOwn(target, REACTIVE_MARKER)) {
        throw new IllegalStateError(
            `@reactive was applied twice to '${target.name || 'a class'}' — each application wraps construction, ` +
                'so remove the duplicate class decorator.'
        );
    }
    reactiveSpec(true)(target, context);

    // TS2545 only allows a `class extends <type-var>` constructor to be written
    // as (...args: any[]), which is banned repo-wide. Widen the base to a concrete
    // constructor so the mixin can accept unknown[] args; the returned class
    // literally extends `target`, so it still is exactly `T` plus extra wiring.
    const Base: new (...args: unknown[]) => object = target;
    const Reactive = class extends Base {
        constructor(...args: unknown[]) {
            super(...args);

            // The source type is wider than this consumer's contract; the assertion is confined to this boundary.
            const instance = this as unknown as Record<string | symbol, unknown>;

            const pending = readPending(instance);

            // ── Process @signal fields ─────────────────────────────────────────
            const sigs = pending?.signals;
            if (sigs) {
                for (const [fieldName, initialValue] of sigs) {
                    const sig = _signal(initialValue);

                    let map = signalMap.get(instance);
                    if (!map) {
                        map = new Map();
                        signalMap.set(instance, map);
                    }
                    map.set(fieldName, sig);

                    Object.defineProperty(instance, fieldName, {
                        get(): unknown {
                            return sig.value;
                        },
                        set(v: unknown): void {
                            sig.value = v;
                        },
                        enumerable: true,
                        configurable: true,
                    });
                }
            }

            // ── Process @effect methods ────────────────────────────────────────
            const effects = pending?.effects;
            if (effects) {
                // The engine's first effect run is synchronous, so a throwing
                // body aborts THIS constructor. Teardown for the effects
                // already registered above must run before the throw
                // propagates, or the half-built instance stays subscribed to
                // every signal its healthy siblings read — unreachable, and
                // uncollectable through those subscriptions.
                try {
                    for (const fn of effects) {
                        const dispose = _effect(() => fn());

                        let disposers = effectDisposers.get(instance);
                        if (!disposers) {
                            disposers = [];
                            effectDisposers.set(instance, disposers);
                        }
                        disposers.push(dispose);
                    }
                } catch (error) {
                    runCleanup(instance);
                    throw error;
                }
            }

            // Drained: the slot is transient scaffolding, gone for the rest of the
            // instance's life. A subclass's own @signal/@effect members create a
            // fresh slot, which nothing consumes — that is what `getSignal`
            // reports as unactivated.
            if (pending !== undefined) {
                Reflect.deleteProperty(instance, PENDING);
            }

            // ── Cleanup ────────────────────────────────────────────────────────
            // Teardown lives in `cleanupMap` (not in the wrappers), so every
            // @reactive class in a hierarchy points at the same teardown and it
            // runs exactly once — even when a subclass re-installs the wrapper.
            // A construction abort (a throwing first @effect run) invokes the
            // same teardown before rethrowing, so the abandoned instance holds
            // no live subscriptions.
            cleanupMap.set(instance, (): void => runCleanup(instance));

            installLifecycleMethod(instance, 'destroy');
            installLifecycleMethod(instance, 'dispose');
            installDisposableMethod(instance);
        }
        // The source type is wider than this consumer's contract; the assertion is confined to this boundary.
    } as unknown as T;

    // Preserve the declared name: the wrapper is anonymous, and diagnostics,
    // inspect labels, and `constructor.name` callers must not degrade to ''.
    Object.defineProperty(Reactive, 'name', { value: target.name, configurable: true });
    Object.defineProperty(Reactive, REACTIVE_MARKER, { value: true });
    return Reactive;
}

export { batch } from '@preact/signals-core';
