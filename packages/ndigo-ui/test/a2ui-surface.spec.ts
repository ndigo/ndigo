/**
 * `<nd-a2ui-surface>`: renders with installed elements and rejects unknown ones.
 */
import { SpecVersion } from '@a2ui/web_core';
import axe from 'axe-core';
import { afterEach, describe, expect, it } from 'vitest';
import { flush } from './_fixtures';
import '../registry/ui/switch/nd-switch';
import '../registry/ui/select/nd-select';
import '../registry/ui/combobox/nd-combobox';
import '../registry/ui/slider/nd-slider';
import '../registry/ui/date-picker/nd-date-picker';
import '../registry/ui/file-upload/nd-file-upload';
import '../registry/ui/tags-input/nd-tags-input';
import '../registry/ui/text/nd-text';
import '../registry/ui/card/nd-card';
import { NdA2UISurface } from '../registry/ui/a2ui-surface/nd-a2ui-surface';

const AXE_OPTIONS = {
    rules: {
        // jsdom has no layout, so contrast and landmark checks are
        // meaningless here (shared with the other axe specs).
        'color-contrast': { enabled: false },
        region: { enabled: false },
    },
};

async function violations(root: Element): Promise<string[]> {
    const results = await axe.run(root, AXE_OPTIONS);
    return results.violations.map((violation) => violation.id);
}

function mount(): NdA2UISurface {
    const surface = document.createElement('nd-a2ui-surface') as NdA2UISurface;
    document.body.append(surface);
    return surface;
}

afterEach(() => {
    document.body.innerHTML = '';
});

describe('<nd-a2ui-surface>', () => {
    it('pins the A2UI 1.0 protocol', () => {
        expect(SpecVersion.V1_0).toBe('1.0');
    });

    it('renders a Text root as element content with its variant', async () => {
        const surface = mount();
        surface.messages = [
            { version: '1.0', createSurface: { surfaceId: 's1', catalogId: 'ndigo-ui' } },
            {
                version: '1.0',
                updateComponents: {
                    surfaceId: 's1',
                    components: [{ id: 'root', component: 'Text', text: 'Release 0.0.1', variant: 'h3' }],
                },
            },
        ];
        await flush();

        const text = document.querySelector('nd-text');
        expect(text?.textContent).toBe('Release 0.0.1');
        expect(text?.getAttribute('variant')).toBe('h3');
    });

    it('resolves a children list into nested elements', async () => {
        const surface = mount();
        surface.messages = [
            { version: '1.0', createSurface: { surfaceId: 's1', catalogId: 'ndigo-ui' } },
            {
                version: '1.0',
                updateComponents: {
                    surfaceId: 's1',
                    components: [
                        { id: 'root', component: 'Card', children: ['title', 'control'] },
                        { id: 'title', component: 'Text', text: 'Notifications', variant: 'h3' },
                        { id: 'control', component: 'Switch', checked: true, label: 'Alerts' },
                    ],
                },
            },
        ];
        await flush();

        const card = document.querySelector('nd-card');
        expect(card).not.toBeNull();
        expect(card?.classList.contains('nd-card')).toBe(true);
        const title = card?.querySelector('nd-text');
        expect(title?.textContent).toBe('Notifications');
        expect(title?.getAttribute('variant')).toBe('h3');
        const control = card?.querySelector('nd-switch');
        expect(control).not.toBeNull();
        expect(control?.getAttribute('label')).toBe('Alerts');
    });

    it('resolves a single child reference', async () => {
        const surface = mount();
        surface.messages = [
            { version: '1.0', createSurface: { surfaceId: 's1', catalogId: 'ndigo-ui' } },
            {
                version: '1.0',
                updateComponents: {
                    surfaceId: 's1',
                    components: [
                        { id: 'root', component: 'Card', child: 'title' },
                        { id: 'title', component: 'Text', text: 'Release notes' },
                    ],
                },
            },
        ];
        await flush();

        const card = document.querySelector('nd-card');
        expect(card?.querySelector('nd-text')?.textContent).toBe('Release notes');
    });

    it('renders a Card root with the surface class', async () => {
        const surface = mount();
        surface.messages = [
            { version: '1.0', createSurface: { surfaceId: 's1', catalogId: 'ndigo-ui' } },
            {
                version: '1.0',
                updateComponents: {
                    surfaceId: 's1',
                    components: [{ id: 'root', component: 'Card' }],
                },
            },
        ];
        await flush();

        expect(document.querySelector('nd-card')?.classList.contains('nd-card')).toBe(true);
    });

    it('renders an installed component with its props', async () => {
        expect(customElements.get('nd-a2ui-surface')).toBeDefined();
        expect(customElements.get('nd-switch')).toBeDefined();
        const surface = mount();
        expect(surface).toBeInstanceOf(NdA2UISurface);
        surface.messages = [
            { version: '1.0', createSurface: { surfaceId: 's1', catalogId: 'ndigo-ui' } },
            {
                version: '1.0',
                updateComponents: {
                    surfaceId: 's1',
                    components: [{ id: 'root', component: 'Switch', checked: true, label: 'Notifications' }],
                },
            },
        ];
        await flush();

        const toggle = surface.querySelector('nd-switch');
        expect(toggle).not.toBeNull();
        expect(toggle?.getAttribute('data-a2ui-id')).toBe('root');
        expect(toggle?.getAttribute('checked')).toBe('true');
        expect(toggle?.getAttribute('label')).toBe('Notifications');
        expect(surface.hasAttribute('data-error')).toBe(false);
    });

    it('drops dangerous props instead of writing arbitrary attributes', async () => {
        const surface = mount();
        surface.messages = [
            { version: '1.0', createSurface: { surfaceId: 's1', catalogId: 'ndigo-ui' } },
            {
                version: '1.0',
                updateComponents: {
                    surfaceId: 's1',
                    components: [
                        {
                            id: 'root',
                            component: 'Switch',
                            checked: true,
                            label: 'Notifications',
                            onclick: 'alert()',
                            on_label: '<script>',
                            href: 'javascript:alert()',
                            srcdoc: '<script>alert()</script>',
                        },
                    ],
                },
            },
        ];
        await flush();

        const toggle = surface.querySelector('nd-switch');
        expect(toggle).not.toBeNull();
        expect(toggle?.getAttribute('checked')).toBe('true');
        expect(toggle?.getAttribute('label')).toBe('Notifications');
        expect(toggle?.getAttribute('onclick')).toBeNull();
        expect(toggle?.getAttribute('on_label')).toBeNull();
        expect(toggle?.getAttribute('href')).toBeNull();
        expect(toggle?.getAttribute('srcdoc')).toBeNull();
    });

    it('renders multiple surfaces under one element', async () => {
        const surface = mount();
        surface.messages = [
            { version: '1.0', createSurface: { surfaceId: 's1', catalogId: 'ndigo-ui' } },
            { version: '1.0', createSurface: { surfaceId: 's2', catalogId: 'ndigo-ui' } },
        ];
        await flush();

        const sections = [...surface.children]
            .filter((node): node is HTMLElement => node instanceof HTMLElement)
            .filter((node) => node.getAttribute('data-a2ui-surface-id') !== null);
        expect(sections.length).toBe(2);
        expect(sections.map((section) => section.getAttribute('data-a2ui-surface-id'))).toEqual(['s1', 's2']);
    });

    it('reports an unknown or uninstalled component instead of rendering it', async () => {
        const surface = mount();
        const errors: string[] = [];
        surface.addEventListener('nd-a2ui-error', (event) => {
            errors.push((event as CustomEvent<{ message: string }>).detail.message);
        });
        surface.messages = [
            { version: '1.0', createSurface: { surfaceId: 's1', catalogId: 'ndigo-ui' } },
            {
                version: '1.0',
                updateComponents: {
                    surfaceId: 's1',
                    components: [{ id: 'root', component: 'Mystery' }],
                },
            },
        ];
        await flush();

        expect(surface.querySelector('nd-switch')).toBeNull();
        expect(surface.getAttribute('data-error')).toBeTruthy();
        expect(errors.length).toBeGreaterThan(0);
    });

    it('names label-carrying form components through a real label part (A11Y-01)', async () => {
        const surface = mount();
        // One component per surface: the A2UI resolver projects each surface
        // from its `root` component.
        const components = [
            { id: 'root', component: 'Select', label: 'Priority' },
            { id: 'root', component: 'Combobox', label: 'Assignee' },
            { id: 'root', component: 'Slider', label: 'Effort' },
            { id: 'root', component: 'DatePicker', label: 'Due date' },
            { id: 'root', component: 'FileUpload', label: 'Attachment' },
            { id: 'root', component: 'TagsInput', label: 'Labels' },
        ];
        surface.messages = [
            { version: '1.0', createSurface: { surfaceId: 's1', catalogId: 'ndigo-ui' } },
            { version: '1.0', createSurface: { surfaceId: 's2', catalogId: 'ndigo-ui' } },
            { version: '1.0', createSurface: { surfaceId: 's3', catalogId: 'ndigo-ui' } },
            { version: '1.0', createSurface: { surfaceId: 's4', catalogId: 'ndigo-ui' } },
            { version: '1.0', createSurface: { surfaceId: 's5', catalogId: 'ndigo-ui' } },
            { version: '1.0', createSurface: { surfaceId: 's6', catalogId: 'ndigo-ui' } },
            {
                version: '1.0',
                updateComponents: {
                    surfaceId: 's1',
                    components: [components[0] as { id: string; component: string; label: string }],
                },
            },
            {
                version: '1.0',
                updateComponents: {
                    surfaceId: 's2',
                    components: [components[1] as { id: string; component: string; label: string }],
                },
            },
            {
                version: '1.0',
                updateComponents: {
                    surfaceId: 's3',
                    components: [components[2] as { id: string; component: string; label: string }],
                },
            },
            {
                version: '1.0',
                updateComponents: {
                    surfaceId: 's4',
                    components: [components[3] as { id: string; component: string; label: string }],
                },
            },
            {
                version: '1.0',
                updateComponents: {
                    surfaceId: 's5',
                    components: [components[4] as { id: string; component: string; label: string }],
                },
            },
            {
                version: '1.0',
                updateComponents: {
                    surfaceId: 's6',
                    components: [components[5] as { id: string; component: string; label: string }],
                },
            },
        ];
        await flush();

        for (const tag of [
            'nd-select',
            'nd-combobox',
            'nd-slider',
            'nd-date-picker',
            'nd-file-upload',
            'nd-tags-input',
        ]) {
            const element = surface.querySelector<HTMLElement>(tag);
            expect(element, tag).not.toBeNull();
            const label = element?.querySelector<HTMLElement>('[data-part="label"]');
            expect(label, `${tag} label part`).not.toBeNull();
            expect(label?.textContent, `${tag} label text`).not.toBe('');
        }
        // The label is a part the machine wires, not a host attribute.
        expect(surface.querySelector<HTMLElement>('nd-select')?.getAttribute('label')).toBeNull();
    });

    it('keeps the switch label attribute contract (A11Y-01 switch parity)', async () => {
        const surface = mount();
        surface.messages = [
            { version: '1.0', createSurface: { surfaceId: 's1', catalogId: 'ndigo-ui' } },
            {
                version: '1.0',
                updateComponents: {
                    surfaceId: 's1',
                    components: [{ id: 'root', component: 'Switch', checked: true, label: 'Notifications' }],
                },
            },
        ];
        await flush();

        const toggle = surface.querySelector<HTMLElement>('nd-switch');
        expect(toggle?.getAttribute('label')).toBe('Notifications');
        expect(toggle?.querySelector('[data-part="label"]')?.textContent).toBe('Notifications');
    });

    it('preserves focus across a re-render by component id (A11Y-03)', async () => {
        const surface = mount();
        surface.messages = [
            { version: '1.0', createSurface: { surfaceId: 's1', catalogId: 'ndigo-ui' } },
            {
                version: '1.0',
                updateComponents: {
                    surfaceId: 's1',
                    components: [{ id: 'root', component: 'Switch', checked: false, label: 'Notifications' }],
                },
            },
        ];
        await flush();

        const first = surface.querySelector<HTMLElement>('nd-switch');
        expect(first).not.toBeNull();
        // The focusable node is the switch's hidden input inside the host.
        const firstInput = first?.querySelector<HTMLElement>('[data-part="hidden-input"]') ?? null;
        expect(firstInput).not.toBeNull();
        firstInput?.focus();
        expect(document.activeElement).toBe(firstInput);

        // A message update replaces the subtree; focus must land back on the
        // re-rendered component's same internal control, not fall to `body`.
        surface.messages = [
            { version: '1.0', createSurface: { surfaceId: 's1', catalogId: 'ndigo-ui' } },
            {
                version: '1.0',
                updateComponents: {
                    surfaceId: 's1',
                    components: [{ id: 'root', component: 'Switch', checked: true, label: 'Notifications' }],
                },
            },
        ];
        await flush();

        const second = surface.querySelector<HTMLElement>('nd-switch');
        expect(second).not.toBe(first);
        const secondInput = second?.querySelector<HTMLElement>('[data-part="hidden-input"]') ?? null;
        expect(document.activeElement).toBe(secondInput);
    });

    it('is axe-clean with a labelled select surface (A11Y-01)', async () => {
        const surface = mount();
        surface.messages = [
            { version: '1.0', createSurface: { surfaceId: 's1', catalogId: 'ndigo-ui' } },
            {
                version: '1.0',
                updateComponents: {
                    surfaceId: 's1',
                    components: [{ id: 'root', component: 'Select', label: 'Priority' }],
                },
            },
        ];
        await flush();

        expect(surface.querySelector('nd-select')).not.toBeNull();
        expect(await violations(surface)).toEqual([]);
    });
});
