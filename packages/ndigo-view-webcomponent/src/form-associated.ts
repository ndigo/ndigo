/**
 * Form-associated custom element support.
 */
const NAME = 'name';
const VALUE = 'value';
const REQUIRED = 'required';
const REQUIRED_MESSAGE = 'Please fill out this field.';
const INVALID_MESSAGE = 'Invalid value.';

/**
 * The attribute a {@link FormAssociatedElement} reflects the platform-pushed
 * disabled state to (`formDisabledCallback`). Framework-namespaced so it never
 * collides with a component's own `disabled` attribute semantics.
 */
const DISABLED_ATTRIBUTE = 'data-ndigo-disabled';

/** A constructor that may be concrete or abstract (mixin bases). */
// oxlint-disable-next-line no-explicit-any -- TS2545: mixin bases require a rest-parameter constructor type.
export type AbstractConstructable<T> = abstract new (...args: any[]) => T;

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

/** Builds a full `ValidityState` snapshot from sparse constraint flags. */
const createValidityState = (flags: ValidityStateFlags): ValidityState => {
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

/** Keeps only active constraint flags in canonical key order. */
const normalizeValidityFlags = (flags: ValidityStateFlags): ValidityStateFlags => {
    const normalized: ValidityStateFlags = {};
    for (const flag of VALIDITY_FLAGS) {
        if (flags[flag] === true) {
            normalized[flag] = true;
        }
    }
    return normalized;
};

/**
 * The form-participation surface produced by {@link AsFormAssociated}.
 *
 * Value semantics mirror a native form control: the `value` **content
 * attribute** is the default (the `form.reset()` target, and it participates
 * in submission from upgrade time), while `.value` is the live submitted
 * value. The platform lifecycle callbacks — `attributeChangedCallback`,
 * `formResetCallback` (restore the default and re-publish it),
 * `formDisabledCallback` (a `<fieldset disabled>` ancestor toggled),
 * `formStateRestoreCallback` (browser restore/autofill) — are implemented by
 * the mixin; see {@link AsFormAssociated} for the full lifecycle table.
 * Constraint validation is exposed through `required`, `validity`,
 * `validationMessage`, `setValidity`, `setCustomValidity`, `checkValidity`,
 * and `reportValidity`, mirroring a native control.
 *
 * @example
 * ```ts
 * const value = {} as FormAssociatedElement;
 * ```
 */
export interface FormAssociatedElement {
    /**
     * The element's `ElementInternals`, or `undefined` on hosts that do not
     * provide them (see {@link AsFormAssociated} for the degradation).
     */
    readonly internals: ElementInternals | undefined;

    /**
     * The form that owns this element, or `null` when it is not
     * form-associated in this host.
     */
    readonly form: HTMLFormElement | null;

    /**
     * The submitted field name (reflects the `name` attribute; assigning an
     * empty string removes the attribute).
     */
    name: string;

    /**
     * The live submitted value; writes route through
     * `ElementInternals.setFormValue` when the host supports it.
     */
    value: string;

    /**
     * The value `form.reset()` restores: the last `value` **content
     * attribute**, or `''` when there is none. Assigning `.value` in script
     * changes the live value only — mirroring native `input.value` versus
     * `input.defaultValue`.
     */
    readonly defaultValue: string;

    /**
     * `true` while the platform has disabled this control (a `fieldset disabled`
     * ancestor); reflects to the `data-ndigo-disabled` attribute.
     */
    readonly disabled: boolean;

    /**
     * Whether the control is required (`required` attribute). A required
     * control whose live `value` is empty reports `validity.valueMissing`.
     */
    required: boolean;

    /**
     * The current constraint-validation state, combining `required`, the
     * flags passed to {@link setValidity}, and
     * {@link setCustomValidity | custom validity}.
     */
    readonly validity: ValidityState;

    /** The current validation message, or `''` when valid. */
    readonly validationMessage: string;

    /** Whether the control participates in constraint validation. */
    readonly willValidate: boolean;

    /**
     * Sets the constraint flags, message, and optional focus anchor. An empty
     * flag set clears custom validity (unless `required` still applies).
     * Mirrors to `ElementInternals.setValidity` when the host provides it.
     *
     * @param flags - Active constraint flags.
     * @param message - Message shown when invalid.
     * @param anchor - Element the browser should focus/report for the error.
     */
    setValidity(flags?: ValidityStateFlags, message?: string, anchor?: HTMLElement): void;

    /**
     * Sets a custom validation error message; an empty string clears the
     * custom error while preserving other constraint flags.
     *
     * @param message - The custom message, or `''` to clear it.
     */
    setCustomValidity(message: string): void;

    /** Returns whether the control is valid, firing `invalid` when not. */
    checkValidity(): boolean;

    /**
     * Reports validity to the user (delegates to `ElementInternals.reportValidity`
     * when available; otherwise focuses the anchor and fires `invalid`).
     */
    reportValidity(): boolean;

    /**
     * Custom-element callback fired for observed attributes (`value`,
     * `required`); subclasses overriding it should call `super`.
     *
     * @param name - Attribute name.
     * @param oldValue - Previous value.
     * @param newValue - New value, or `null` when removed.
     */
    attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void;

    /**
     * FACE callback: tracks form-owner changes so the mixin can listen for the
     * owning form's `reset` event (and stay portable on jsdom, where the
     * platform does not invoke `formResetCallback`).
     *
     * @param form - The new owning form, or `null` when disassociated.
     */
    formAssociatedCallback(form: HTMLFormElement | null): void;

    /** FACE callback: restores the default value when the owning form resets. */
    formResetCallback(): void;

    /**
     * FACE callback: tracks a `<fieldset disabled>` ancestor toggle.
     *
     * @param disabled - `true` while disabled.
     */
    formDisabledCallback(disabled: boolean): void;

    /**
     * FACE callback: adopts a browser-restored or autofilled state.
     *
     * @param state - Saved state.
     * @param mode - `'restore'` or `'autocomplete'`.
     */
    formStateRestoreCallback(state: string | File | FormData | null, mode: 'restore' | 'autocomplete'): void;
}

/**
 * Returns the element's `ElementInternals`, or `undefined` when the host does
 * not support form association.
 *
 * The degradation is deliberate and documented: evergreen browsers provide
 * `attachInternals()` for form-associated custom elements, while SSR (no DOM)
 * and ARIA-only `ElementInternals` implementations (jsdom 31 has
 * `attachInternals()`, but its internals lack `setFormValue`, `setValidity`,
 * and `form`) either have no method or reject the call. In that case the
 * element still reflects `name`/`value`, but nothing is submitted — form
 * participation is a progressive enhancement, never a hard failure. Tests
 * under jsdom can install `installFormAssociatedFixture()` from `@ndigo/test`
 * for form participation; see the accessibility guide.
 */
function acquireInternals(element: HTMLElement): ElementInternals | undefined {
    if (typeof element.attachInternals !== 'function') {
        return undefined;
    }
    try {
        return element.attachInternals();
    } catch {
        return undefined;
    }
}

/**
 * Marks a custom element as form-associated (FACE) and bridges its value into
 * native form submission through `ElementInternals`.
 *
 * Ndigo contract: a form-associated element submits **standard** form data
 * (`name=value`, encoded by the browser exactly like a native control), so the
 * server path is unchanged — `@bodyMapping`/`dataBinderValue` and Zod
 * validation read the same `application/x-www-form-urlencoded` / multipart
 * payload, and a wrapped native `<input>` is not needed. There is **no
 * per-component wrapper**: expose `name`/`value`, write `value`, and the
 * browser does the rest (the element also appears in `form.elements`).
 *
 * The mixin sets the `formAssociated` static flag (required by the platform),
 * observes the `value` and `required` attributes, acquires `ElementInternals`
 * in the constructor when the host supports it, and exposes `internals`/`form`,
 * `name`/`value`/`defaultValue`/`disabled`, the validity surface
 * (`validity`/`validationMessage`/`willValidate`, `setValidity`,
 * `setCustomValidity`, `checkValidity`, `reportValidity`), and the FACE
 * lifecycle callbacks. Its base constraint accepts abstract constructors, so
 * `AsFormAssociated(AbstractWebComponent)` compiles without casts.
 *
 * ## Value semantics
 *
 * Like a native `<input>`, the **content attribute is the default** and the
 * **IDL property is the live value**. A server-rendered or declarative
 * `<rating-input name="rating" value="5">` therefore both submits `5` and
 * makes `5` the reset target; assigning `.value = '9'` in script changes only
 * the live/submitted value. `formResetCallback()` restores the default and
 * re-publishes it through `setFormValue`, so a stale value is never submitted
 * after `form.reset()`.
 *
 * ## Lifecycle
 *
 * | Callback                   | When the platform invokes it                     | Effect                                             |
 * | :------------------------- | :----------------------------------------------- | :------------------------------------------------- |
 * | `attributeChangedCallback` | `value`/`required` attribute set/removed         | records the default; updates required validity      |
 * | `formAssociatedCallback`   | form owner attached/changed                      | rebinds the form `reset` listener                   |
 * | `formResetCallback`        | owning form `reset()`                            | restores the default value, re-`setFormValue`      |
 * | `formDisabledCallback`     | a `<fieldset disabled>` ancestor toggles         | sets `disabled`, reflects `data-ndigo-disabled`     |
 * | `formStateRestoreCallback` | browser restore / autofill                       | adopts a string state as the live value            |
 *
 * `formResetCallback` also runs from the mixin's own `reset` listener on the
 * owning form, so `form.reset()` restores the default in jsdom too (where the
 * platform does not invoke FACE callbacks). Browsers may call the callback
 * twice; the restore is idempotent.
 *
 * Assigning `value` calls `setFormValue`; the property never reflects back to
 * the attribute, so there is no feedback loop. Once `.value` has been assigned,
 * a `value` attribute write updates only the default (the native dirty-value
 * rule), and `formResetCallback` clears that state.
 *
 * ## Validity
 *
 * `validity`/`validationMessage` mirror a native control. `required` is
 * attribute-backed and contributes `valueMissing` whenever the live value is
 * empty. Components report additional constraints through
 * `setValidity(flags, message, anchor?)` or `setCustomValidity(message)`;
 * `checkValidity()` fires `invalid` when invalid and `reportValidity()` reports
 * it to the user. When `ElementInternals.setValidity` exists, the mixin mirrors
 * the effective flags and message into it; on hosts without it (jsdom and
 * other ARIA-only shims) the local state still works and never throws.
 *
 * @param superclass - The base class to extend (typically `HTMLElement` or
 *   `AbstractWebComponent`; may be abstract).
 * @returns A form-associated subclass carrying the {@link FormAssociatedElement} surface.
 *
 * @example
 * ```ts
 * class RatingInput extends AsFormAssociated(AbstractWebComponent) {
 *     set model(model: { score: number }) {
 *         this.value = String(model.score);
 *     }
 *     render(): void {}
 * }
 * customElements.define('rating-input', RatingInput); // <form><rating-input name="rating" value="5">
 * ```
 */
export const AsFormAssociated = <T extends AbstractConstructable<HTMLElement>>(
    superclass: T
): AbstractConstructable<FormAssociatedElement> & T => {
    abstract class AbstractFormAssociated extends superclass implements FormAssociatedElement {
        /**
         * Platform flag opting the element into form association; MUST be set
         * before `customElements.define` for the form owner to see it.
         */
        static formAssociated = true;

        /**
         * The `value` and `required` attributes are observed so declarative
         * controls participate in submission and required validation (WC-D).
         * Subclasses that declare their own `observedAttributes` MUST keep
         * both names in the list.
         */
        static observedAttributes = [VALUE, REQUIRED];

        #internals: ElementInternals | undefined = acquireInternals(this);
        #value = '';
        #defaultValue = '';
        #disabled = false;
        /**
         * Whether `.value` was assigned (script, user input, restore). Mirrors
         * the native dirty-value flag: a later `value` attribute write moves
         * the default but must not clobber the live value.
         */
        #dirty = false;
        #constraintFlags: ValidityStateFlags = {};
        #validityMessage = '';
        #customMessage = '';
        #validityAnchor: HTMLElement | undefined;
        #validity: ValidityState = createValidityState({});
        #validationMessage = '';
        /** Last state mirrored into `ElementInternals.setValidity` (avoids repeat calls). */
        #publishedValidity = '';
        #form: HTMLFormElement | null = null;
        #handleFormReset = (event: Event): void => {
            if (!event.defaultPrevented) {
                this.formResetCallback();
            }
        };

        // oxlint-disable-next-line no-explicit-any -- TS2545: mixin constructor must be exactly (...args: any[]).
        constructor(...args: any[]) {
            super(...args);
        }

        get internals(): ElementInternals | undefined {
            return this.#internals;
        }

        get form(): HTMLFormElement | null {
            return this.#internals?.form ?? this.#closestForm();
        }

        /**
         * Locates the nearest ancestor form when the host's `ElementInternals`
         * has no `form` (jsdom degradation). Browser hosts use `internals.form`,
         * which also honors the `form` attribute.
         */
        #closestForm(): HTMLFormElement | null {
            return typeof this.closest === 'function' ? this.closest('form') : null;
        }

        /**
         * Attaches/detaches the owning form's `reset` listener. Called from
         * `connectedCallback`, `disconnectedCallback`, and
         * `formAssociatedCallback`; rebinding the same form is a no-op.
         */
        #bindForm(form: HTMLFormElement | null): void {
            if (form === this.#form) {
                return;
            }
            this.#form?.removeEventListener('reset', this.#handleFormReset);
            this.#form = form;
            form?.addEventListener('reset', this.#handleFormReset);
        }

        /**
         * Tracks the owning form on connect so jsdom tests (which do not run
         * FACE association callbacks) still get working `reset` restoration.
         */
        connectedCallback(): void {
            (
                superclass as unknown as {
                    prototype: { connectedCallback?: () => void };
                }
            ).prototype.connectedCallback?.call(this);
            this.#bindForm(this.form);
        }

        /**
         * Detaches the `reset` listener when the element leaves the DOM.
         */
        disconnectedCallback(): void {
            (
                superclass as unknown as {
                    prototype: { disconnectedCallback?: () => void };
                }
            ).prototype.disconnectedCallback?.call(this);
            this.#bindForm(null);
        }

        /**
         * Tracks form-owner changes (the platform callback) by rebinding the
         * `reset` listener. In browsers this also works when a form is linked
         * through the `form` attribute.
         *
         * @param form - The new owning form, or `null` when disassociated.
         */
        formAssociatedCallback(form: HTMLFormElement | null): void {
            this.#bindForm(form);
        }

        get name(): string {
            return this.getAttribute(NAME) ?? '';
        }

        set name(value: string) {
            if (value) {
                this.setAttribute(NAME, value);
            } else if (this.hasAttribute(NAME)) {
                // WC-H: an empty assignment clears the attribute so the
                // control stops contributing to the submission.
                this.removeAttribute(NAME);
            }
        }

        get value(): string {
            return this.#value;
        }

        set value(value: string) {
            this.#dirty = true;
            this.#publish(value);
        }

        /** Stores the live value and submits it, without touching the dirty flag. */
        #publish(value: string): void {
            this.#value = value;
            // `setFormValue` is absent on ARIA-only ElementInternals shims
            // (jsdom); the optional call keeps that degradation silent.
            this.#internals?.setFormValue?.(value);
            this.#invalidateValidity();
            this.#syncValidity();
        }

        get defaultValue(): string {
            return this.#defaultValue;
        }

        get disabled(): boolean {
            return this.#disabled;
        }

        get required(): boolean {
            return this.hasAttribute(REQUIRED);
        }

        set required(value: boolean) {
            if (value) {
                this.setAttribute(REQUIRED, '');
            } else if (this.hasAttribute(REQUIRED)) {
                this.removeAttribute(REQUIRED);
            }
            this.#invalidateValidity();
            this.#syncValidity();
        }

        get validity(): ValidityState {
            this.#syncValidity();
            return this.#validity;
        }

        get validationMessage(): string {
            this.#syncValidity();
            return this.#validationMessage;
        }

        get willValidate(): boolean {
            return this.#internals?.willValidate ?? !this.#disabled;
        }

        /**
         * Sets the active constraint flags, message, and optional focus anchor.
         *
         * @param flags - Active validity flags (empty clears custom constraints).
         * @param message - Message shown when invalid.
         * @param anchor - Element focused/reported for the error.
         */
        setValidity(flags: ValidityStateFlags = {}, message = '', anchor?: HTMLElement): void {
            this.#constraintFlags = normalizeValidityFlags(flags);
            this.#validityMessage = message;
            this.#customMessage = '';
            this.#validityAnchor = anchor;
            this.#invalidateValidity();
            this.#syncValidity();
        }

        /**
         * Sets or clears a custom validation message, preserving any flags set
         * through `setValidity`.
         *
         * @param message - The custom error message, or `''` to clear it.
         */
        setCustomValidity(message: string): void {
            this.#customMessage = message;
            this.#invalidateValidity();
            this.#syncValidity();
        }

        /** Returns whether the control is valid, firing `invalid` when not. */
        checkValidity(): boolean {
            this.#syncValidity();
            if (!this.willValidate) {
                return true;
            }
            if (this.#validity.valid) {
                return true;
            }
            this.dispatchEvent(new Event('invalid', { cancelable: true }));
            return false;
        }

        /**
         * Reports validity to the user. Delegates to the platform when
         * available; otherwise focuses the validity anchor and fires `invalid`.
         */
        reportValidity(): boolean {
            this.#syncValidity();
            if (!this.willValidate || this.#validity.valid) {
                return true;
            }
            const internals = this.#internals;
            if (typeof internals?.reportValidity === 'function') {
                return internals.reportValidity();
            }
            this.#validityAnchor?.focus();
            this.dispatchEvent(new Event('invalid', { cancelable: true }));
            return false;
        }

        /** Marks validity as changed since the last ElementInternals mirror. */
        #invalidateValidity(): void {
            this.#publishedValidity = '';
        }

        /** Builds the effective flags: custom constraints, custom error, required. */
        #effectiveFlags(): ValidityStateFlags {
            const flags = normalizeValidityFlags(this.#constraintFlags);
            if (this.#customMessage) {
                flags.customError = true;
            }
            if (this.required && this.#value === '') {
                flags.valueMissing = true;
            }
            return flags;
        }

        /** Computes the local validity state and mirrors it to ElementInternals. */
        #syncValidity(): void {
            const flags = this.#effectiveFlags();
            const hasFlags = Object.keys(flags).length > 0;
            const message = this.#customMessage
                ? this.#customMessage
                : this.#validityMessage
                  ? this.#validityMessage
                  : hasFlags
                    ? this.required && this.#value === ''
                        ? REQUIRED_MESSAGE
                        : INVALID_MESSAGE
                    : '';
            this.#validity = createValidityState(flags);
            this.#validationMessage = message;

            const internals = this.#internals;
            if (typeof internals?.setValidity !== 'function') {
                return;
            }
            const signature = `${Object.keys(flags).join(',')}|${message}`;
            if (signature === this.#publishedValidity) {
                return;
            }
            this.#publishedValidity = signature;
            if (!hasFlags) {
                internals.setValidity({});
                return;
            }
            if (this.#validityAnchor) {
                internals.setValidity(flags, message, this.#validityAnchor);
            } else {
                internals.setValidity(flags, message);
            }
        }

        /**
         * Reflects the observed `value`/`required` attributes into the
         * submitted value, reset default, and required validity (WC-D). The
         * platform fires this for server-rendered attributes at upgrade time
         * and on later attribute writes.
         *
         * @param name - The attribute name (`value` or `required`).
         * @param _oldValue - The previous attribute value (unused).
         * @param newValue - The new attribute value, or `null` when removed.
         */
        attributeChangedCallback(name: string, _oldValue: string | null, newValue: string | null): void {
            if (name === REQUIRED) {
                this.#invalidateValidity();
                this.#syncValidity();
                return;
            }
            if (name !== VALUE) {
                return;
            }
            this.#defaultValue = newValue ?? '';
            // Native semantics: the attribute feeds the default, and the live
            // value only while nothing has assigned it (dirty flag).
            if (!this.#dirty) {
                this.#publish(this.#defaultValue);
            }
        }

        /**
         * Restores the default value when the owning form is reset (HI-3) and
         * re-publishes it through `setFormValue`, so the next submission
         * carries the reset value instead of the stale one. The mixin listens
         * to the owning form's `reset` event, so this runs in jsdom too (and
         * may run twice in browsers; both calls are idempotent).
         */
        formResetCallback(): void {
            // A reset restores the default and clears the dirty flag, as the
            // platform does for native controls.
            this.#dirty = false;
            this.#publish(this.#defaultValue);
        }

        /**
         * Tracks the disabled state the platform pushes when a `fieldset disabled`
         * ancestor toggles, reflecting it to the
         * `data-ndigo-disabled` attribute for styling and JS inspection.
         *
         * The custom element has no platform-level `disabled` attribute, so
         * this callback is the only signal of the platform state.
         *
         * @param disabled - `true` while the control is disabled.
         */
        formDisabledCallback(disabled: boolean): void {
            this.#disabled = disabled;
            this.toggleAttribute(DISABLED_ATTRIBUTE, disabled);
        }

        /**
         * Adopts a browser-restored / autofilled state as the live value.
         *
         * @param state - The saved state: a string is adopted as `value`; a
         *   `File`/`FormData` payload is forwarded straight to `setFormValue`.
         * @param _mode - `'restore'` (history/back) or `'autocomplete'` (autofill).
         */
        formStateRestoreCallback(state: string | File | FormData | null, _mode: 'restore' | 'autocomplete'): void {
            if (typeof state === 'string') {
                this.value = state;
                return;
            }
            this.#internals?.setFormValue?.(state);
        }
    }

    return AbstractFormAssociated;
};
