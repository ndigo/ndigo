/**
 * `<nd-switch>` — toggle built on the Zag.js switch machine.
 *
 * Markup can be just text: the element creates the `<label>` root, hidden
 * checkbox, control, thumb, and label span. Authored parts are respected, and
 * a `label` attribute supplies the text when no label content is authored.
 */
import { connect as connectSwitch, machine as switchMachine } from '@zag-js/switch';
import type { Api as SwitchApi } from '@zag-js/switch';
import { normalizeProps, spreadProps } from '@zag-js/vanilla';
import { defineElement, NdElement } from '@/lib/base-element';
import { createZagElement } from '@/lib/zag-element';
import { ownPart } from '@/lib/structure-element';

let nextId = 0;

export class NdSwitch extends NdElement {
    static observedAttributes = ['checked', 'disabled', 'readonly', 'required', 'invalid', 'name', 'label'];

    #machineId = '';
    #labelFromAttribute = false;
    #controller = createZagElement({
        machine: switchMachine,
        connect: (service) => connectSwitch(service, normalizeProps),
        props: () => ({
            id: this.#machineId,
            checked: this.hasAttribute('checked'),
            disabled: this.hasAttribute('disabled'),
            readOnly: this.hasAttribute('readonly'),
            required: this.hasAttribute('required'),
            invalid: this.hasAttribute('invalid'),
            name: this.getAttribute('name') ?? undefined,
            onCheckedChange: (details) => {
                this.toggleAttribute('checked', details.checked);
                this.emit('checked-change', details);
            },
        }),
        render: (api) => this.#render(api),
    });

    protected onConnect(): void {
        this.#machineId ||= this.id || `nd-switch-${++nextId}`;
        this.#ensureStructure();
        this.#syncLabelText();
        this.#controller.start();
    }

    protected onDisconnect(): void {
        this.#controller.stop();
    }

    attributeChangedCallback(name: string, _previous: string | null, value: string | null): void {
        if (name === 'label') {
            this.#syncLabelText();
            return;
        }
        if (name === 'checked') {
            this.#controller.updateProps({ checked: value !== null });
            return;
        }
        this.#controller.updateProps({
            disabled: this.hasAttribute('disabled'),
            readOnly: this.hasAttribute('readonly'),
            required: this.hasAttribute('required'),
            invalid: this.hasAttribute('invalid'),
            name: this.getAttribute('name') ?? undefined,
        });
    }

    #ensureStructure(): void {
        let root = ownPart<HTMLElement>(this, 'root');
        if (!root) {
            root = this.ownerDocument.createElement('label');
            root.dataset.part = 'root';

            const input = this.ownerDocument.createElement('input');
            input.dataset.part = 'hidden-input';
            // The authored `checked` attribute is the reset default: native
            // form.reset() restores checkedness from defaultChecked, which is
            // only seeded here (the machine owns checkedness afterward). This
            // mirrors the FACE contract the view-webcomponent mixin uses —
            // the value attribute records the reset default.
            input.defaultChecked = this.hasAttribute('checked');

            const control = this.ownerDocument.createElement('span');
            control.dataset.part = 'control';
            const thumb = this.ownerDocument.createElement('span');
            thumb.dataset.part = 'thumb';
            control.append(thumb);

            const label = this.ownerDocument.createElement('span');
            label.dataset.part = 'label';
            label.append(...this.childNodes);

            root.append(input, control, label);
            this.append(root);
            return;
        }

        // Authored nodes beside the root belong inside it.
        for (const node of Array.from(this.childNodes)) {
            if (node !== root) root.append(node);
        }

        const existingInput = ownPart<HTMLInputElement>(root, 'hidden-input');
        if (existingInput) {
            // Late-authored default: keep the reset default in sync when the
            // input was created before the checked attribute landed.
            existingInput.defaultChecked ||= this.hasAttribute('checked');
        } else {
            const input = this.ownerDocument.createElement('input');
            input.dataset.part = 'hidden-input';
            input.defaultChecked = this.hasAttribute('checked');
            root.prepend(input);
        }
    }

    /**
     * Falls back to the `label` attribute when the element has no authored
     * label content, so protocol renderers (A2UI) can name the switch without
     * injecting child nodes. Authored label content always wins.
     */
    #syncLabelText(): void {
        const root = ownPart<HTMLElement>(this, 'root');
        const label = root?.querySelector<HTMLElement>('[data-part="label"]');
        if (!label) return;
        const text = this.getAttribute('label');
        if (text === null) {
            if (!this.#labelFromAttribute) return;
            label.textContent = '';
            this.#labelFromAttribute = false;
            return;
        }
        if (label.childElementCount > 0) return;
        if (!this.#labelFromAttribute && (label.textContent ?? '').trim() !== '') return;
        label.textContent = text;
        this.#labelFromAttribute = true;
    }

    #render(api: SwitchApi): void {
        const root = ownPart<HTMLElement>(this, 'root');
        const input = root?.querySelector<HTMLElement>('[data-part="hidden-input"]') ?? null;
        const control = root?.querySelector<HTMLElement>('[data-part="control"]') ?? null;
        const thumb = root?.querySelector<HTMLElement>('[data-part="thumb"]') ?? null;
        const label = root?.querySelector<HTMLElement>('[data-part="label"]') ?? null;

        if (root) spreadProps(root, api.getRootProps());
        if (input) spreadProps(input, api.getHiddenInputProps());
        if (control) spreadProps(control, api.getControlProps());
        if (thumb) spreadProps(thumb, api.getThumbProps());
        if (label) spreadProps(label, api.getLabelProps());
    }
}

defineElement('nd-switch', NdSwitch);
