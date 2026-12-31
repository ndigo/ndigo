/**
 */
// @vitest-environment jsdom
import { describe, expect, test, vi } from 'vitest';
import { Constructable } from '@ndigo/core';
import { AbstractWebComponent } from '../src/abstract-web-component';
import { AsFormAssociated, FormAssociatedElement } from '../src/form-associated';

class RatingInputElement extends AsFormAssociated(HTMLElement) {}
customElements.define('rating-input', RatingInputElement);

// The abstract base is accepted without a cast, and lifecycle overrides are
// typed by FormAssociatedElement through the mixin's return type.
class AbstractBasedInputElement extends AsFormAssociated(AbstractWebComponent) {
    override attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
        super.attributeChangedCallback(name, oldValue, newValue);
    }

    override formAssociatedCallback(form: HTMLFormElement | null): void {
        super.formAssociatedCallback(form);
    }

    override formResetCallback(): void {
        super.formResetCallback();
    }

    override formDisabledCallback(disabled: boolean): void {
        super.formDisabledCallback(disabled);
    }

    override formStateRestoreCallback(state: string | File | FormData | null, mode: 'restore' | 'autocomplete'): void {
        super.formStateRestoreCallback(state, mode);
    }

    render(): void {
        this.setAttribute('data-rendered', '');
    }
}
customElements.define('abstract-based-input', AbstractBasedInputElement);

// `document.createElement('rating-input')` returns the generic HTMLElement
// type; intersect it with the mixin's FormAssociatedElement surface so the
// specs can drive the callbacks and validity API directly.
type RatingInputInstance = HTMLElement & FormAssociatedElement;

// The mixin's declared return type (Constructable<FormAssociatedElement> & T)
// does not surface its static members, so expose them here for the specs that
// assert the platform-facing flags.
const RatingInputClass = RatingInputElement as typeof RatingInputElement & {
    readonly formAssociated: boolean;
    readonly observedAttributes: string[];
};

const createRatingInput = (): RatingInputInstance =>
    document.createElement('rating-input') as unknown as RatingInputInstance;

/**
 * A host without `attachInternals` — the SSR / legacy-shim degradation path.
 */
class NoInternalsHost {
    #attributes: Record<string, string> = {};

    getAttribute(name: string): string | null {
        return this.#attributes[name] ?? null;
    }

    setAttribute(name: string, value: string): void {
        this.#attributes[name] = value;
    }

    hasAttribute(name: string): boolean {
        return name in this.#attributes;
    }

    removeAttribute(name: string): void {
        delete this.#attributes[name];
    }
}

class NoInternalsElement extends AsFormAssociated(NoInternalsHost as unknown as Constructable<HTMLElement>) {}

describe('AsFormAssociated', () => {
    test('a value attribute write does not clobber an assigned live value', () => {
        const element = createRatingInput();

        element.setAttribute('value', '5');
        expect(element.value).toBe('5');

        element.value = '9';
        element.setAttribute('value', '7');

        // Native dirty-value semantics: the attribute moves the default only.
        expect(element.value).toBe('9');
        expect(element.defaultValue).toBe('7');

        element.formResetCallback();
        expect(element.value).toBe('7');

        // A reset clears the dirty state, so the next attribute write applies.
        element.setAttribute('value', '3');
        expect(element.value).toBe('3');
    });

    test('marks the element form-associated via the static flag', () => {
        expect(RatingInputClass.formAssociated).toBe(true);
    });

    test('acquires ElementInternals for a defined custom element', () => {
        const element = createRatingInput();

        expect(element.internals).toBeDefined();
        expect(element.internals?.constructor.name).toBe('ElementInternals');
    });

    test('reflects name from and to the name attribute', () => {
        const element = createRatingInput();

        element.name = 'rating';
        expect(element.getAttribute('name')).toBe('rating');
        expect(element.name).toBe('rating');
    });

    test('degrades to no internals (and never throws) when attachInternals is unavailable', () => {
        const element = new NoInternalsElement();

        expect(element.internals).toBeUndefined();
        expect(element.form).toBeNull();
        expect(() => {
            element.value = '5';
        }).not.toThrow();
        expect(element.value).toBe('5');
    });

    test('writes value without throwing on ARIA-only ElementInternals (jsdom has no setFormValue)', () => {
        const element = createRatingInput();
        // jsdom 31 exposes ARIA-only internals: `setFormValue` (FACE submission)
        // is absent, so the guarded write is a silent no-op.
        expect(typeof element.internals?.setFormValue).not.toBe('function');

        element.value = '5';
        expect(element.value).toBe('5');
    });

    test('a native <input>-free form reports the element via form.elements when supported', () => {
        const form = document.createElement('form');
        const element = createRatingInput();
        element.name = 'rating';
        element.value = '5';
        form.append(element);
        document.body.append(form);

        if ([...form.elements].includes(element)) {
            // FACE-capable host: the element is a form control and its value
            // serializes into standard form data like a native field.
            expect(element.form).toBe(form);
            expect(new FormData(form).get('rating')).toBe('5');
        } else {
            // jsdom 31: no form participation, so FormData omits the element,
            // but the mixin's `form` getter still resolves the ancestor form.
            expect(element.form).toBe(form);
            expect(new FormData(form).get('rating')).toBeNull();
        }
    });

    test('observes the value attribute and records it as the reset default (WC-D)', () => {
        expect(RatingInputClass.observedAttributes).toContain('value');

        const element = createRatingInput();
        element.setAttribute('value', '5');

        expect(element.value).toBe('5');
        expect(element.defaultValue).toBe('5');
    });

    test('formResetCallback restores the default value and re-publishes it (HI-3)', () => {
        // jsdom-only claim: the restored value/default are asserted here;
        // `setFormValue` is absent without the FACE fixture, so FormData
        // publication is covered by the fixture and Chromium probes.
        const element = createRatingInput();
        element.setAttribute('value', '5');
        element.value = '9';

        element.formResetCallback();

        expect(element.value).toBe('5');
        expect(element.defaultValue).toBe('5');
    });

    test('formResetCallback clears a property-only value back to the empty default (HI-3)', () => {
        const element = createRatingInput();
        element.value = '9';

        element.formResetCallback();

        expect(element.value).toBe('');
    });

    test('form.reset() restores the default through the owning form reset listener', () => {
        const form = document.createElement('form');
        const element = createRatingInput();
        element.name = 'rating';
        element.setAttribute('value', '5');
        element.value = '9';
        form.append(element);
        document.body.append(form);

        try {
            // jsdom's form.reset() dispatches the reset event but does not call
            // FACE callbacks; the mixin's listener performs the restore.
            form.reset();

            expect(element.value).toBe('5');
            expect(element.defaultValue).toBe('5');
        } finally {
            form.remove();
        }
    });

    test('a detached element drops the old form reset listener and reconnects to a new form', () => {
        const first = document.createElement('form');
        const second = document.createElement('form');
        const element = createRatingInput();
        element.setAttribute('value', '4');
        first.append(element);
        document.body.append(first, second);

        try {
            element.value = '8';
            first.reset();
            expect(element.value).toBe('4');

            second.append(element);
            element.value = '8';
            first.reset();
            expect(element.value).toBe('8');
            second.reset();
            expect(element.value).toBe('4');
        } finally {
            first.remove();
            second.remove();
        }
    });

    test('reflects the platform disabled state to data-ndigo-disabled', () => {
        // jsdom-only claim: jsdom implements no FACE disabled semantics, so the
        // callback is invoked directly; the platform-driven invocation
        // (`<fieldset disabled>`) is verified in browser probes.
        const element = createRatingInput();
        expect(element.disabled).toBe(false);

        element.formDisabledCallback(true);
        expect(element.disabled).toBe(true);
        expect(element.hasAttribute('data-ndigo-disabled')).toBe(true);

        element.formDisabledCallback(false);
        expect(element.disabled).toBe(false);
        expect(element.hasAttribute('data-ndigo-disabled')).toBe(false);
    });

    test('adopts a restored string state as the live value', () => {
        const element = createRatingInput();

        element.formStateRestoreCallback('3', 'restore');

        expect(element.value).toBe('3');
    });

    test('clears the name attribute on an empty assignment (WC-H)', () => {
        const element = createRatingInput();
        element.name = 'rating';
        expect(element.getAttribute('name')).toBe('rating');

        element.name = '';

        expect(element.hasAttribute('name')).toBe(false);
        expect(element.name).toBe('');
    });

    test('accepts an abstract base (AbstractWebComponent) and types lifecycle overrides', () => {
        const element = document.createElement('abstract-based-input') as AbstractBasedInputElement;

        expect(element).toBeInstanceOf(AbstractBasedInputElement);
        element.render();
        expect(element.hasAttribute('data-rendered')).toBe(true);
        element.setAttribute('value', '4');
        element.value = '8';
        element.formResetCallback();
        expect(element.value).toBe('4');
    });

    test('required reflects the attribute and contributes valueMissing', () => {
        const element = createRatingInput();
        expect(element.validity.valid).toBe(true);
        expect(element.validationMessage).toBe('');
        expect(element.required).toBe(false);

        element.required = true;
        expect(element.hasAttribute('required')).toBe(true);
        expect(element.validity.valueMissing).toBe(true);
        expect(element.validity.valid).toBe(false);
        expect(element.validationMessage).toBe('Please fill out this field.');

        let invalidEvents = 0;
        element.addEventListener('invalid', () => {
            invalidEvents += 1;
        });
        expect(element.checkValidity()).toBe(false);
        expect(invalidEvents).toBe(1);

        element.value = '5';
        expect(element.validity.valid).toBe(true);
        expect(element.validationMessage).toBe('');
        expect(element.checkValidity()).toBe(true);

        element.removeAttribute('required');
        expect(element.required).toBe(false);
    });

    test('setValidity and setCustomValidity update flags, messages, and clear', () => {
        const element = createRatingInput();

        element.setValidity({ rangeUnderflow: true }, 'Pick at least one');
        expect(element.validity.rangeUnderflow).toBe(true);
        expect(element.validity.valid).toBe(false);
        expect(element.validationMessage).toBe('Pick at least one');

        element.setCustomValidity('Custom error');
        expect(element.validity.customError).toBe(true);
        expect(element.validity.rangeUnderflow).toBe(true);
        expect(element.validationMessage).toBe('Custom error');

        element.setCustomValidity('');
        expect(element.validity.customError).toBe(false);
        expect(element.validity.rangeUnderflow).toBe(true);
        expect(element.validationMessage).toBe('Pick at least one');

        element.setValidity({});
        expect(element.validity.valid).toBe(true);
        expect(element.validationMessage).toBe('');
    });

    test('mirrors validity into ElementInternals.setValidity when available', () => {
        const element = createRatingInput();
        const internals = element.internals;
        expect(internals).toBeDefined();
        if (!internals) return;

        const setValidity = vi.fn();
        Object.defineProperty(internals, 'setValidity', { configurable: true, value: setValidity });

        const anchor = document.createElement('button');
        element.setValidity({ badInput: true }, 'Bad value', anchor);
        expect(setValidity).toHaveBeenLastCalledWith({ badInput: true }, 'Bad value', anchor);

        element.setValidity({});
        expect(setValidity).toHaveBeenLastCalledWith({});
    });

    test('reportValidity focuses the anchor and fires invalid in jsdom fallback', () => {
        const element = createRatingInput();
        const anchor = document.createElement('button');
        document.body.append(anchor);
        element.setValidity({ badInput: true }, 'Bad value', anchor);

        let invalidEvents = 0;
        element.addEventListener('invalid', () => {
            invalidEvents += 1;
        });

        expect(element.reportValidity()).toBe(false);
        expect(document.activeElement).toBe(anchor);
        expect(invalidEvents).toBe(1);

        element.setValidity({});
        expect(element.reportValidity()).toBe(true);
        anchor.remove();
    });

    test('disabled controls are barred from validation', () => {
        const element = createRatingInput();
        element.required = true;
        expect(element.willValidate).toBe(true);
        expect(element.checkValidity()).toBe(false);

        element.formDisabledCallback(true);
        expect(element.willValidate).toBe(false);
        expect(element.checkValidity()).toBe(true);
        expect(element.reportValidity()).toBe(true);
    });
});
