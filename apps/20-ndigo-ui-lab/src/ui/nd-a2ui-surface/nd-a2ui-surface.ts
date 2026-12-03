/**
 * `<nd-a2ui-surface>` — renders A2UI 1.0 messages with the ndigo-ui elements
 * the application installed.
 *
 * Protocol handling (message validation, surface/data models, node resolution)
 * comes from `@a2ui/web_core`. This element owns only the DOM projection: the
 * component allowlist (the generated map, filtered to elements the app
 * actually defines) and the props/children/actions mapping onto custom
 * elements. Unknown types report `nd-a2ui-error` instead of rendering.
 */
import {
    Catalog,
    effect,
    getValue,
    isComponentNode,
    MessageProcessor,
    NodeResolver,
    SpecVersion,
} from '@a2ui/web_core';
import type {
    Catalog as CatalogType,
    ComponentApi,
    ComponentNode,
    FunctionImplementation,
    ProcessableMessagePayload,
} from '@a2ui/web_core';
import { defineElement, NdElement } from '@/lib/base-element';
import { COMPONENT_ELEMENTS } from './component-map';

type A2UINode = ComponentNode;

const CATALOG_ID = 'ndigo-ui';

/**
 * A2UI components whose `label` prop names a form control: the surface
 * renders it as the component's `[data-part="label"]` part so the machine
 * wires `aria-labelledby`, instead of a host attribute nothing consumes.
 * `Switch` is deliberately absent — it consumes a `label` attribute itself.
 */
const LABEL_PART_COMPONENTS: ReadonlySet<string> = new Set([
    'Combobox',
    'Select',
    'Slider',
    'DatePicker',
    'FileUpload',
    'TagsInput',
]);

/**
 * A2UI components whose `text` prop is the element's content, not a host
 * attribute: the generic attribute mapping would leave a display element
 * (`nd-text`) visually empty.
 */
const TEXT_CONTENT_COMPONENTS: ReadonlySet<string> = new Set(['Text']);

/**
 * The A2UI surface element.
 */
export class NdA2UISurface extends NdElement {
    #messages: ProcessableMessagePayload | undefined;
    #processor: MessageProcessor | undefined;
    #resolvers: NodeResolver[] = [];
    #stop: Array<() => void> = [];
    #sections: HTMLElement[] = [];

    /** The A2UI messages to render (an array, a single message, or a wrapper). */
    set messages(value: ProcessableMessagePayload) {
        this.#messages = value;
        if (this.isConnected) this.#apply();
    }

    get messages(): ProcessableMessagePayload | undefined {
        return this.#messages;
    }

    protected onConnect(): void {
        if (this.getAttribute('role') === null) this.setAttribute('role', 'region');
        if (this.getAttribute('aria-live') === null) this.setAttribute('aria-live', 'polite');
        if (this.#messages !== undefined) this.#apply();
    }

    protected onDisconnect(): void {
        this.#teardown();
    }

    #apply(): void {
        // Record focus BEFORE teardown removes the old projection: the active
        // element may live inside the subtree and would otherwise be detached
        // along with it. The record is the component id plus the
        // part/tag path from the component root to the focused node, so
        // focusable internal controls (a switch's hidden input) restore
        // precisely.
        const focusRecord = this.#captureFocus();
        this.#teardown();
        const catalog = this.#catalog();
        if (catalog === undefined) {
            this.#fail('no installed ndigo-ui components define an A2UI element');
            return;
        }
        try {
            const processor = new MessageProcessor([catalog], undefined, { version: SpecVersion.V1_0 });
            processor.processMessages(this.#messages as ProcessableMessagePayload);
            const surfaces = [...processor.model.surfacesMap.values()];
            if (surfaces.length === 0) {
                processor.dispose();
                this.#fail('the A2UI messages did not create a surface');
                return;
            }
            for (const surface of surfaces) {
                const resolver = new NodeResolver(surface);
                this.#resolvers.push(resolver);
                const section = this.ownerDocument.createElement('div');
                this.#sections.push(section);
                section.setAttribute('data-a2ui-surface-id', surface.id);
                section.setAttribute('tabindex', '-1');
                // The HOST carries `role="region"` + the live-region contract
                // (set in `onConnect`); a nested region would duplicate the
                // landmark (axe `landmark-unique`), so the section stays a
                // plain group container.
                section.setAttribute('role', 'group');
                // Connect before the first effect run: the focus restore
                // targets nodes inside this section, and `.focus()` is a
                // no-op on detached elements.
                this.append(section);
                const stop = effect(() => {
                    const root = getValue(resolver.rootNode);
                    section.replaceChildren(
                        root === undefined ? this.ownerDocument.createTextNode('') : this.#renderNode(root)
                    );
                    if (focusRecord !== null) {
                        // Restore inside the re-rendered component with the
                        // same id; a part that no longer exists falls back to
                        // the closest surviving ancestor.
                        let target: Element | null = section.querySelector(
                            `[data-a2ui-id="${CSS.escape(focusRecord.id)}"]`
                        );
                        for (const selector of focusRecord.path) {
                            const next = target?.querySelector(selector) ?? null;
                            if (next === null) break;
                            target = next;
                        }
                        if (target instanceof HTMLElement) target.focus();
                    }
                });
                this.#stop.push(stop);
            }
            this.#processor = processor;
        } catch (error) {
            this.#fail(error instanceof Error ? error.message : String(error));
        }
    }

    /**
     * Records the focused element as a restorable path (component id plus
     * part/tag chain from the component root), or `null` when focus lies
     * outside this surface.
     */
    #captureFocus(): { readonly id: string; readonly path: readonly string[] } | null {
        const activeElement = this.ownerDocument.activeElement;
        if (!(activeElement instanceof HTMLElement) || !this.contains(activeElement)) {
            return null;
        }
        const componentRoot = activeElement.closest<HTMLElement>('[data-a2ui-id]');
        if (!componentRoot) {
            return null;
        }
        const path: string[] = [];
        let node: Element | null = activeElement;
        while (node !== null && node !== componentRoot) {
            const part = (node as HTMLElement).dataset['part'];
            path.unshift(part !== undefined ? `[data-part="${part}"]` : node.tagName.toLowerCase());
            node = node.parentElement;
        }
        return { id: componentRoot.dataset['a2uiId'] ?? '', path };
    }

    #teardown(): void {
        for (const stop of this.#stop) {
            try {
                stop();
            } catch {
                // An effect can be disposed again — harmless.
            }
        }
        this.#stop = [];
        for (const resolver of this.#resolvers) {
            try {
                resolver.dispose();
            } catch {
                // A resolver can be disposed again — harmless.
            }
        }
        this.#resolvers = [];
        // Re-apply replaces the projection: stale sections must go with the
        // disposed resolvers, or every messages assignment duplicates the
        // whole surface in the DOM.
        for (const section of this.#sections) {
            section.remove();
        }
        this.#sections = [];
        this.#processor?.dispose();
        this.#processor = undefined;
    }

    #catalog(): CatalogType<ComponentApi, FunctionImplementation> | undefined {
        const components: Record<string, unknown> = {};
        for (const [name, tag] of Object.entries(COMPONENT_ELEMENTS)) {
            if (customElements.get(tag) === undefined) continue;
            components[name] = {
                type: 'object',
                description: `${name} — rendered as <${tag}>.`,
                properties: {
                    component: { const: name },
                    id: { type: 'string' },
                    // Child references. The names are the contract: the
                    // protocol resolver maps them to the spec's `Child` /
                    // `ChildList` schemas, whose marks make the binder
                    // resolve the ids into live component nodes. Undeclared,
                    // the props render as host attributes instead.
                    child: { $ref: '#/$defs/Child' },
                    children: { $ref: '#/$defs/ChildList' },
                },
                required: ['component', 'id'],
                additionalProperties: true,
            };
        }
        if (Object.keys(components).length === 0) return undefined;
        // `fromJson` types its function entries as `FunctionApi`; this catalog
        // defines components only, so the executable-function view is exact.
        return Catalog.fromJson(
            {
                catalogId: CATALOG_ID,
                protocolVersion: '1.0',
                components,
                $defs: {
                    anyComponent: {
                        oneOf: Object.keys(components).map((name) => ({ $ref: `#/components/${name}` })),
                        discriminator: { propertyName: 'component' },
                    },
                },
            },
            SpecVersion.V1_0
            // The source type is wider than this consumer's contract; the assertion is confined to this boundary.
        ) as unknown as CatalogType<ComponentApi, FunctionImplementation>;
    }

    #renderNode(node: A2UINode): Node {
        const tag = COMPONENT_ELEMENTS[node.type];
        if (tag === undefined || customElements.get(tag) === undefined) {
            this.#fail(`unknown or uninstalled A2UI component '${node.type}'`);
            return this.ownerDocument.createComment(`unknown component ${node.type}`);
        }
        const element = this.ownerDocument.createElement(tag);
        element.setAttribute('data-a2ui-id', node.componentId);
        for (const [key, value] of Object.entries(getValue(node.props))) {
            if (key === 'component' || key === 'id' || key === 'catalogId') continue;
            if (isComponentNode(value)) {
                element.append(this.#renderNode(value as A2UINode));
                continue;
            }
            if (Array.isArray(value) && value.length > 0 && value.every((item) => isComponentNode(item))) {
                for (const child of value) element.append(this.#renderNode(child as A2UINode));
                continue;
            }
            if (typeof value === 'function') {
                const action = value as () => void | Promise<void>;
                element.addEventListener(actionEvent(key), () => {
                    void action();
                });
                continue;
            }
            if (value === undefined || value === null || typeof value === 'object') continue;
            // Display components carry their run in `text`; it is the
            // element's content, so the generic attribute mapping would
            // render an empty element.
            if (key === 'text' && TEXT_CONTENT_COMPONENTS.has(node.type)) {
                element.textContent = typeof value === 'string' ? value : String(value);
                continue;
            }
            // The accessible-name contract: label-carrying form
            // components get a real `[data-part="label"]` the machine can
            // wire, not a host attribute their render pass ignores.
            if (key === 'label' && LABEL_PART_COMPONENTS.has(node.type)) {
                const text = typeof value === 'string' ? value : String(value);
                if (text !== '') {
                    const label = this.ownerDocument.createElement('label');
                    label.dataset.part = 'label';
                    label.textContent = text;
                    // Prepend so the label precedes any control/item parts
                    // regardless of the props' authoring order.
                    element.prepend(label);
                }
                continue;
            }
            if (isSafeA2uiPropKey(key) === false) continue;
            const attribute = camelToKebab(key);
            if (!isSafeAttribute(attribute, value)) continue;
            element.setAttribute(attribute, String(value));
        }
        return element;
    }

    #fail(message: string): void {
        this.setAttribute('data-error', message);
        this.emit('a2ui-error', { message });
    }
}

const URL_ATTRIBUTES: Record<string, true> = {
    href: true,
    src: true,
    action: true,
    formaction: true,
    poster: true,
    'xlink:href': true,
};

const BLOCKED_ATTRIBUTES: Record<string, true> = {
    style: true,
    srcdoc: true,
};

function isSafeA2uiPropKey(key: string): boolean {
    const normalized = key.toLowerCase();
    return (
        normalized !== '__proto__' &&
        normalized !== 'constructor' &&
        normalized !== 'prototype' &&
        !key.startsWith('on')
    );
}

function isSafeAttribute(attribute: string, value: unknown): boolean {
    if (!/^[a-z][a-z0-9-]*$/u.test(attribute)) return false;
    if (attribute.startsWith('on-')) return false;
    if (BLOCKED_ATTRIBUTES[attribute]) return false;
    if (URL_ATTRIBUTES[attribute]) {
        if (typeof value !== 'string') return false;
        try {
            const parsed = new URL(value, 'https://ndigo.invalid');
            return parsed.protocol === 'https:' || parsed.protocol === 'http:';
        } catch {
            return false;
        }
    }
    return true;
}

function camelToKebab(value: string): string {
    return value.replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`);
}

function actionEvent(key: string): string {
    if (key === 'action') return 'click';
    return key.startsWith('on') ? key.slice(2).toLowerCase() : key;
}

defineElement('nd-a2ui-surface', NdA2UISurface);
