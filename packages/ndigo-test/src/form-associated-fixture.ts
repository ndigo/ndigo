/**
 * jsdom fixture for form-associated custom elements (FACE).
 */
/* oxlint-disable @ndigo/no-browser-globals -- jsdom-only fixture: installFormAssociatedFixture requires a DOM and throws before touching globals when none is installed */
import { IllegalStateError } from '@ndigo/core';

/** Mutable per-element form value state captured from `ElementInternals.setFormValue`. */
interface FormValueRecord {
    hasValue: boolean;
    value: File | string | FormData | null;
}

/** Validity mirror stored by the fixture's `ElementInternals.setValidity`. */
interface ValidityRecord {
    validity: ValidityState;
    message: string;
}

const VALIDITY_FLAGS = [
    'badInput',
    'customError',
    'patternMismatch',
    'rangeOverflow',
    'rangeUnderflow',
    'stepMismatch',
    'tooLong',
    'tooShort',
    'typeMismatch',
    'valueMissing',
] as const satisfies readonly (keyof ValidityStateFlags)[];

/** Builds a `ValidityState`-shaped snapshot for the fixture's setValidity mirror. */
const createValidityState = (flags: ValidityStateFlags = {}): ValidityState => {
    const state = {
        badInput: flags.badInput === true,
        customError: flags.customError === true,
        patternMismatch: flags.patternMismatch === true,
        rangeOverflow: flags.rangeOverflow === true,
        rangeUnderflow: flags.rangeUnderflow === true,
        stepMismatch: flags.stepMismatch === true,
        tooLong: flags.tooLong === true,
        tooShort: flags.tooShort === true,
        typeMismatch: flags.typeMismatch === true,
        valueMissing: flags.valueMissing === true,
    };
    return { ...state, valid: !VALIDITY_FLAGS.some((flag) => state[flag]) };
};

const EMPTY_VALIDITY = createValidityState();

/** Resolves the form owner for an element (nearest form or `form="id"`). */
const resolveForm = (element: HTMLElement): HTMLFormElement | null => {
    const formId = element.getAttribute('form');
    if (formId) {
        const form = element.ownerDocument?.getElementById(formId);
        if (form?.tagName === 'FORM') {
            return form as HTMLFormElement;
        }
    }
    return element.closest('form');
};

/** Computes the element's associated `<label>` list for hosts without `internals.labels`. */
const resolveLabels = (element: HTMLElement): NodeList => {
    const document = element.ownerDocument;
    if (!document) {
        return [] as unknown as NodeList;
    }
    const id = element.id;
    const labels = Array.from(document.querySelectorAll('label')).filter(
        (label) => (id !== '' && label.getAttribute('for') === id) || label.contains(element)
    );
    Object.defineProperty(labels, 'item', {
        enumerable: false,
        value: (index: number): HTMLLabelElement | null => labels[index] ?? null,
    });
    return labels as unknown as NodeList;
};

/** Appends one `setFormValue` payload onto a FormData. */
const appendFormValue = (target: FormData, name: string, value: File | string | FormData | null): void => {
    if (value === null) {
        return;
    }
    if (typeof value === 'string') {
        target.append(name, value);
        return;
    }
    if (typeof Blob !== 'undefined' && value instanceof Blob) {
        target.append(name, value);
        return;
    }
    if (typeof value === 'object' && 'entries' in value && typeof value.entries === 'function') {
        for (const [key, entryValue] of value.entries()) {
            target.append(key, entryValue as string | Blob);
        }
    }
};

/** The minimal FACE surface the fixture adds to jsdom's ARIA-only ElementInternals. */
interface FixtureInternals extends ElementInternals {
    form: HTMLFormElement | null;
}

/**
 * Installs a jsdom FACE fixture: decorates `HTMLElement.prototype.attachInternals`
 * with `form`, `labels` (when missing), `setFormValue`, and `setValidity`, wraps
 * `FormData` so FACE values serialize into `new FormData(form)`, and includes
 * associated FACE elements in `form.elements`.
 *
 * jsdom 31 implements `attachInternals()` but not FACE form participation
 * (`setFormValue`, `setValidity`, `form`, `labels` in older patch releases).
 * Install this fixture before creating/appending elements in a
 * `// @vitest-environment jsdom` test file, append the form to `document.body`
 * so the mixin's `connectedCallback` binds the reset listener, and call the
 * returned restore function when done (for example in `afterAll`).
 *
 * @returns A restore function that reinstates the original `attachInternals`,
 *   `FormData`, and `form.elements`.
 * @throws IllegalStateError When no DOM is installed (run under jsdom).
 *
 * @example
 * ```ts
 * import { installFormAssociatedFixture } from '@ndigo/test';
 *
 * declare const form: HTMLFormElement;
 * const restore = installFormAssociatedFixture();
 * // define component, build form, append to document.body
 * // expect(new FormData(form).get('rating')).toBe('5');
 * form.reset(); // restores the authored value through the mixin
 * restore();
 * ```
 */
export function installFormAssociatedFixture(): () => void {
    if (
        typeof globalThis.document === 'undefined' ||
        typeof HTMLElement === 'undefined' ||
        typeof HTMLFormElement === 'undefined' ||
        typeof FormData === 'undefined'
    ) {
        throw new IllegalStateError(
            'installFormAssociatedFixture requires a DOM — run the test under // @vitest-environment jsdom.'
        );
    }

    const records = new Map<HTMLElement, FormValueRecord>();
    const validityRecords = new WeakMap<HTMLElement, ValidityRecord>();
    const registered = new Set<HTMLElement>();
    const decorated = new WeakSet<ElementInternals>();

    const recordFor = (element: HTMLElement): FormValueRecord => {
        let record = records.get(element);
        if (!record) {
            record = { hasValue: false, value: null };
            records.set(element, record);
        }
        return record;
    };

    const decorateInternals = (element: HTMLElement, internals: ElementInternals): void => {
        if (decorated.has(internals)) {
            return;
        }
        decorated.add(internals);
        registered.add(element);
        const record = recordFor(element);

        if (!('form' in internals) || internals.form === undefined) {
            Object.defineProperty(internals, 'form', {
                configurable: true,
                enumerable: true,
                get: (): HTMLFormElement | null => resolveForm(element),
            });
        }
        // jsdom 31 exposes an empty labels collection even when the element
        // has labels; shadow it with the computed association.
        Object.defineProperty(internals, 'labels', {
            configurable: true,
            enumerable: true,
            get: (): NodeList => resolveLabels(element),
        });
        if (typeof internals.setFormValue !== 'function') {
            Object.defineProperty(internals, 'setFormValue', {
                configurable: true,
                enumerable: false,
                value: (value: File | string | FormData | null): void => {
                    record.hasValue = value !== null && value !== undefined;
                    record.value = value;
                },
            });
        }
        if (typeof internals.setValidity !== 'function') {
            Object.defineProperty(internals, 'setValidity', {
                configurable: true,
                enumerable: false,
                value: (flags: ValidityStateFlags = {}, message = ''): void => {
                    validityRecords.set(element, { validity: createValidityState(flags), message });
                },
            });
            if (!('validity' in internals)) {
                Object.defineProperty(internals, 'validity', {
                    configurable: true,
                    enumerable: true,
                    get: (): ValidityState => validityRecords.get(element)?.validity ?? EMPTY_VALIDITY,
                });
            }
            if (!('validationMessage' in internals)) {
                Object.defineProperty(internals, 'validationMessage', {
                    configurable: true,
                    enumerable: true,
                    get: (): string => validityRecords.get(element)?.message ?? '',
                });
            }
        }
    };

    const elementPrototype = HTMLElement.prototype as HTMLElement & {
        attachInternals?: () => ElementInternals;
    };
    const previousAttachInternals = elementPrototype.attachInternals;
    if (typeof previousAttachInternals === 'function') {
        elementPrototype.attachInternals = function (this: HTMLElement): ElementInternals {
            const internals = previousAttachInternals.call(this);
            decorateInternals(this, internals);
            return internals;
        };
    } else {
        elementPrototype.attachInternals = function (this: HTMLElement): ElementInternals {
            const internals = {} as ElementInternals;
            decorateInternals(this, internals);
            return internals as FixtureInternals;
        };
    }

    const NativeFormData = globalThis.FormData;
    class FixtureFormData extends NativeFormData {
        constructor(form?: HTMLFormElement, submitter?: HTMLElement | null) {
            super(form, submitter);
            if (!form) {
                return;
            }
            for (const element of registered) {
                if (resolveForm(element) !== form) {
                    continue;
                }
                if (element.hasAttribute('disabled') || element.hasAttribute('data-ndigo-disabled')) {
                    continue;
                }
                const name = element.getAttribute('name');
                const record = records.get(element);
                if (!name || !record?.hasValue) {
                    continue;
                }
                appendFormValue(this, name, record.value);
            }
        }
    }
    globalThis.FormData = FixtureFormData;

    const formPrototype = HTMLFormElement.prototype;
    const elementsDescriptor = Object.getOwnPropertyDescriptor(formPrototype, 'elements');
    const nativeElementsGetter = elementsDescriptor?.get;
    if (elementsDescriptor?.configurable && typeof nativeElementsGetter === 'function') {
        Object.defineProperty(formPrototype, 'elements', {
            configurable: true,
            enumerable: elementsDescriptor.enumerable,
            get(this: HTMLFormElement): HTMLFormControlsCollection {
                const base = nativeElementsGetter.call(this) as HTMLFormControlsCollection;
                const faceElements = [...registered].filter((element) => resolveForm(element) === this);
                if (faceElements.length === 0) {
                    return base;
                }
                return new Proxy(base, {
                    get(target, property, receiver): unknown {
                        if (property === 'length') {
                            return target.length + faceElements.length;
                        }
                        if (property === Symbol.iterator) {
                            return function* (): Generator<Element> {
                                yield* Array.from(target);
                                yield* faceElements;
                            };
                        }
                        if (property === 'item') {
                            return (index: number): Element | null =>
                                index < target.length
                                    ? target.item(index)
                                    : (faceElements[index - target.length] ?? null);
                        }
                        if (property === 'namedItem') {
                            return (name: string): Element | RadioNodeList | null =>
                                target.namedItem(name) ??
                                faceElements.find((element) => element.getAttribute('name') === name) ??
                                null;
                        }
                        if (typeof property === 'string' && /^(0|[1-9]\d*)$/.test(property)) {
                            const index = Number(property);
                            return index < target.length ? target.item(index) : faceElements[index - target.length];
                        }
                        const value = Reflect.get(target, property, receiver);
                        return typeof value === 'function' ? value.bind(target) : value;
                    },
                });
            },
        });
    }

    let restored = false;
    return (): void => {
        if (restored) {
            return;
        }
        restored = true;
        if (previousAttachInternals === undefined) {
            Reflect.deleteProperty(elementPrototype, 'attachInternals');
        } else {
            elementPrototype.attachInternals = previousAttachInternals;
        }
        globalThis.FormData = NativeFormData;
        if (elementsDescriptor) {
            Object.defineProperty(formPrototype, 'elements', elementsDescriptor);
        }
    };
}
