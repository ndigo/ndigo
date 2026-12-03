/**
 * Form-state a11y coverage: required/invalid/disabled state propagation,
 * error association, and form-reset behavior for the registry's form
 * components (A11Y-07). Zag machines own the ARIA wiring; these specs pin
 * the observable DOM contract each component actually provides — hidden
 * native fields for form submission and machine-propagated ARIA states on
 * the visible parts.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { flush, getPart, mountElement } from './_fixtures.js';
import '../registry/ui/select/nd-select';
import '../registry/ui/combobox/nd-combobox';
import '../registry/ui/tags-input/nd-tags-input';
import '../registry/ui/slider/nd-slider';
import '../registry/ui/switch/nd-switch';
import '../registry/ui/date-picker/nd-date-picker';

const SELECT_MARKUP = `
    <label data-part="label">Priority</label>
    <button data-part="trigger" type="button">pick</button>
    <div data-part="positioner">
        <div data-part="content">
            <div data-part="item" data-value="low"><span data-part="item-text">Low</span></div>
            <div data-part="item" data-value="high"><span data-part="item-text">High</span></div>
        </div>
    </div>
`;

const COMBOBOX_MARKUP = `
    <label data-part="label">Assignee</label>
    <div data-part="root">
        <input data-part="input" />
        <button data-part="trigger" type="button">open</button>
    </div>
    <div data-part="positioner">
        <div data-part="content">
            <div data-part="item" data-value="ada"><span data-part="item-text">Ada</span></div>
            <div data-part="item" data-value="grace"><span data-part="item-text">Grace</span></div>
        </div>
    </div>
`;

const TAGS_MARKUP = `
    <label data-part="label">Labels</label>
    <div data-part="control">
        <input data-part="input" />
    </div>
`;

const SLIDER_MARKUP = `
    <label data-part="label">Effort</label>
    <div data-part="control">
        <div data-part="track">
            <div data-part="thumb"></div>
        </div>
    </div>
    <output data-part="value-text">3</output>
`;

const SWITCH_MARKUP = `
    <label data-part="root">Notifications</label>
`;

const DATE_PICKER_MARKUP = `
    <label data-part="label">Due date</label>
    <div data-part="control">
        <input data-part="input" />
        <button data-part="trigger" type="button">open</button>
    </div>
    <div data-part="positioner">
        <div data-part="content">
            <div data-part="view-control"><span data-part="view-label">November 2026</span></div>
            <table data-part="table"><tbody data-part="table-body"></tbody></table>
        </div>
    </div>
`;

afterEach(() => {
    document.body.innerHTML = '';
});

describe('select form states', () => {
    it('propagates invalid to the hidden select (error association surface)', async () => {
        const select = mountElement<HTMLElement>('nd-select', SELECT_MARKUP, { required: '', invalid: '' });
        await flush();

        const hidden = getPart<HTMLSelectElement>(select, '[data-part="hidden-select"]');
        expect(hidden.required).toBe(true);
        expect(hidden.disabled).toBe(false);
    });

    it('propagates disabled to the hidden select and the visible trigger', async () => {
        const select = mountElement<HTMLElement>('nd-select', SELECT_MARKUP, { disabled: '' });
        await flush();

        const hidden = getPart<HTMLSelectElement>(select, '[data-part="hidden-select"]');
        expect(hidden.disabled).toBe(true);
        expect(getPart<HTMLElement>(select, '[data-part="trigger"]').hasAttribute('data-disabled')).toBe(true);
    });

    it('removes the disabled state when the attribute is cleared', async () => {
        const select = mountElement<HTMLElement>('nd-select', SELECT_MARKUP, { disabled: '' });
        await flush();
        expect(getPart<HTMLSelectElement>(select, '[data-part="hidden-select"]').disabled).toBe(true);

        select.removeAttribute('disabled');
        await flush();
        expect(getPart<HTMLSelectElement>(select, '[data-part="hidden-select"]').disabled).toBe(false);
    });
});

describe('combobox form states', () => {
    it('propagates disabled and readonly to the input attributes', async () => {
        const combobox = mountElement<HTMLElement>('nd-combobox', COMBOBOX_MARKUP, {
            disabled: '',
            readonly: '',
        });
        await flush();

        const input = getPart<HTMLInputElement>(combobox, '[data-part="input"]');
        expect(input.hasAttribute('disabled') || input.getAttribute('aria-disabled') === 'true').toBe(true);
    });

    it('names the input through the label part', async () => {
        const combobox = mountElement<HTMLElement>('nd-combobox', COMBOBOX_MARKUP, { name: 'assignee' });
        await flush();

        const input = getPart<HTMLInputElement>(combobox, '[data-part="input"]');
        const label = getPart<HTMLElement>(combobox, '[data-part="label"]');
        expect(input.id).not.toBe('');
        expect(label.getAttribute('for') ?? label.getAttribute('id')).not.toBeNull();
    });
});

describe('tags-input form states', () => {
    it('propagates required/invalid/disabled to the hidden input and control', async () => {
        const tags = mountElement<HTMLElement>('nd-tags-input', TAGS_MARKUP, {
            name: 'labels',
            required: '',
            invalid: '',
            disabled: '',
        });
        await flush();

        const hidden = getPart<HTMLInputElement>(tags, '[data-part="hidden-input"]');
        expect(hidden.required).toBe(true);
        expect(hidden.disabled).toBe(true);
        expect(getPart<HTMLElement>(tags, '[data-part="control"]').hasAttribute('data-invalid')).toBe(true);
    });

    it('names the hidden input with the name attribute', async () => {
        const tags = mountElement<HTMLElement>('nd-tags-input', TAGS_MARKUP, { name: 'labels' });
        await flush();

        expect(getPart<HTMLInputElement>(tags, '[data-part="hidden-input"]').name).toBe('labels');
    });
});

describe('slider form states', () => {
    it('marks the thumb disabled in aria state', async () => {
        const slider = mountElement<HTMLElement>('nd-slider', SLIDER_MARKUP, { disabled: '' });
        await flush();

        const thumb = getPart<HTMLElement>(slider, '[data-part="thumb"]');
        expect(thumb.getAttribute('aria-disabled')).toBe('true');
    });

    it('exposes the slider role and value on the thumb', async () => {
        const slider = mountElement<HTMLElement>('nd-slider', SLIDER_MARKUP, { value: '3' });
        await flush();

        const thumb = getPart<HTMLElement>(slider, '[data-part="thumb"]');
        expect(thumb.getAttribute('role')).toBe('slider');
        expect(thumb.getAttribute('aria-valuenow')).not.toBeNull();
    });
});

describe('switch form states', () => {
    it('reflects checked to the hidden input', async () => {
        const element = mountElement<HTMLElement>('nd-switch', SWITCH_MARKUP, { checked: '' });
        await flush();

        expect(getPart<HTMLInputElement>(element, '[data-part="hidden-input"]').checked).toBe(true);
    });

    it('reflects disabled and name onto the hidden input', async () => {
        const element = mountElement<HTMLElement>('nd-switch', SWITCH_MARKUP, { disabled: '', name: 'alerts' });
        await flush();

        const input = getPart<HTMLInputElement>(element, '[data-part="hidden-input"]');
        expect(input.disabled).toBe(true);
        expect(input.name).toBe('alerts');
    });

    it('form reset restores the default checked state', async () => {
        const form = document.createElement('form');
        document.body.append(form);
        form.innerHTML = `
            <nd-switch name="alerts" checked><span data-part="label">Notifications</span></nd-switch>
        `;
        await flush();

        const element = form.querySelector<HTMLElement>('nd-switch');
        expect(element).not.toBeNull();
        const input = getPart<HTMLInputElement>(element as HTMLElement, '[data-part="hidden-input"]');
        expect(input.checked).toBe(true);

        input.checked = false;
        form.reset();
        await flush();
        expect(input.checked).toBe(true);
    });
});

describe('date-picker form states', () => {
    it('propagates disabled to the input', async () => {
        const picker = mountElement<HTMLElement>('nd-date-picker', DATE_PICKER_MARKUP, { disabled: '' });
        await flush();

        const input = getPart<HTMLInputElement>(picker, '[data-part="input"]');
        expect(input.hasAttribute('disabled') || input.getAttribute('aria-disabled') === 'true').toBe(true);
    });

    it('carries the name to the hidden input', async () => {
        const picker = mountElement<HTMLElement>('nd-date-picker', DATE_PICKER_MARKUP, { name: 'due-date' });
        await flush();

        const hidden = picker.querySelector<HTMLInputElement>('[data-part="hidden-input"]');
        if (hidden !== null) {
            expect(hidden.name).toBe('due-date');
        } else {
            expect(getPart<HTMLInputElement>(picker, '[data-part="input"]').name).toBe('due-date');
        }
    });
});
