/**
 */
import { describe, it, expect } from 'vitest';
import { Route } from '@ndigo/router';
import { WebComponentView } from '../src/view';
import { DOMElementViewTarget, likeDOMViewTarget } from '../src/engine';
import { tagMapping } from '../src/tag-mapping';
import { viewMapping } from '../src/view-mapping';

const mockRoute = { path: '/test' } as Route;

/** A model-aware custom element: assigning `model` re-renders it. */
class ExistingElement extends HTMLElement {
    model: unknown;

    connectedCallback(): void {}
}
customElements.define('existing-el', ExistingElement);

// ── tagMapping Decorator ─────────────────────────────────────────

describe('tagMapping', () => {
    it('stores tag name in constructor metadata', () => {
        @tagMapping('my-element')
        class MyElement extends HTMLElement {}

        expect(tagMapping.get(MyElement)).toBe('my-element');
        expect(tagMapping.has(MyElement)).toBe(true);
    });

    it('deletes tag mapping from metadata', () => {
        @tagMapping('temp-element')
        class TempElement extends HTMLElement {}

        tagMapping.delete(TempElement);
        expect(tagMapping.get(TempElement)).toBeUndefined();
        expect(tagMapping.has(TempElement)).toBe(false);
    });

    it('returns undefined for classes without tag mapping', () => {
        class PlainElement extends HTMLElement {}
        expect(tagMapping.get(PlainElement)).toBeUndefined();
        expect(tagMapping.has(PlainElement)).toBe(false);
    });

    it('tagMapping.has returns true for decorated class', () => {
        @tagMapping('has-element')
        class HasElement extends HTMLElement {}

        expect(tagMapping.has(HasElement)).toBe(true);
    });

    it('setting tag mapping via define stores on the constructor', () => {
        class DynamicElement extends HTMLElement {}
        tagMapping.define('dynamic-element', DynamicElement);
        expect(tagMapping.get(DynamicElement)).toBe('dynamic-element');

        tagMapping.delete(DynamicElement);
    });

    it('defines the custom element in the browser registry', () => {
        const tagName = 'test-registry-element';

        expect(() => customElements.define(tagName, class extends HTMLElement {})).not.toThrow();
    });
});

// ── viewMapping Decorator ─────────────────────────────────────────

describe('viewMapping', () => {
    it('stores view name in constructor metadata', () => {
        @viewMapping('myView')
        class MyView {}

        expect(viewMapping.get(MyView)).toBe('myView');
        expect(viewMapping.has(MyView)).toBe(true);
    });

    it('deletes view mapping from metadata', () => {
        @viewMapping('tempView')
        class TempView {}

        viewMapping.delete(TempView);
        expect(viewMapping.get(TempView)).toBeUndefined();
        expect(viewMapping.has(TempView)).toBe(false);
    });

    it('returns undefined for classes without view mapping', () => {
        class PlainClass {}
        expect(viewMapping.get(PlainClass)).toBeUndefined();
        expect(viewMapping.has(PlainClass)).toBe(false);
    });

    it('setting view mapping via define stores on the constructor', () => {
        class DynamicClass {}
        viewMapping.define('dynamicView', DynamicClass);
        expect(viewMapping.get(DynamicClass)).toBe('dynamicView');

        viewMapping.delete(DynamicClass);
    });
});

// ── DOMElementViewTarget ──────────────────────────────────────────

describe('DOMElementViewTarget', () => {
    it('throws TypeError when created with null element', () => {
        expect(() => new DOMElementViewTarget(null)).toThrow(TypeError);
    });

    it('throws TypeError when created with undefined element', () => {
        expect(() => new DOMElementViewTarget(undefined as unknown as HTMLElement | null)).toThrow(TypeError);
    });

    it('creates target with element and exposes container', () => {
        const el = document.createElement('div');
        const target = new DOMElementViewTarget(el);

        expect(target.container).toBe(el);
        expect((target.container as HTMLElement).innerHTML).toBe('');
    });

    it('prepare clears innerHTML and resets for render', () => {
        const el = document.createElement('div');
        el.innerHTML = '<span>old</span>';
        const target = new DOMElementViewTarget(el);

        target.prepare(mockRoute);
        expect(el.innerHTML).toBe('');
    });

    it('commit appends output element to container', () => {
        const el = document.createElement('div');
        const target = new DOMElementViewTarget(el);

        const output = document.createElement('my-view');
        target.commit(output, { test: true }, mockRoute);

        expect(el.children.length).toBe(1);
        expect(el.children[0].tagName.toLowerCase()).toBe('my-view');
    });

    it('commit replaces a same-tag non-model-aware child instead of discarding the output', () => {
        const el = document.createElement('div');
        const existing = document.createElement('span');
        existing.textContent = 'old';
        el.appendChild(existing);
        const target = new DOMElementViewTarget(el);

        const rendered = document.createElement('span');
        rendered.textContent = 'new';
        target.commit(rendered, {}, mockRoute);

        expect(el.children.length).toBe(1);
        expect(el.textContent).toBe('new');
    });

    it('commit parses string output as a fragment', () => {
        // `StringTemplateView` and other fragment views produce markup, and
        // `ViewTarget.commit` receives `unknown` — a string is valid output.
        const el = document.createElement('div');
        const target = new DOMElementViewTarget(el);

        target.commit('<footer><p>Built with Ndigo</p></footer>', {}, mockRoute);

        expect(el.children.length).toBe(1);
        expect((el.firstElementChild as HTMLElement).tagName.toLowerCase()).toBe('footer');
        expect(el.textContent).toContain('Built with Ndigo');
    });

    it('re-commits identical markup after the host was mutated externally', () => {
        const el = document.createElement('div');
        const target = new DOMElementViewTarget(el);

        target.commit('<p>one</p>', {}, mockRoute);
        // Another target or component code touches the host.
        el.appendChild(document.createElement('span'));

        target.commit('<p>one</p>', {}, mockRoute);

        expect(el.innerHTML).toBe('<p>one</p>');
    });

    it('commit replaces previous string output instead of stacking', () => {
        const el = document.createElement('div');
        const target = new DOMElementViewTarget(el);

        target.commit('<p>first</p>', {}, mockRoute);
        target.commit('<p>second</p>', {}, mockRoute);

        expect(el.children.length).toBe(1);
        expect(el.textContent).toBe('second');
    });

    it('clear empties container without destroying', () => {
        const el = document.createElement('div');
        const target = new DOMElementViewTarget(el);

        const output = document.createElement('span');
        target.commit(output, {}, mockRoute);
        expect(el.children.length).toBe(1);

        target.clear();
        expect(el.innerHTML).toBe('');
        expect(target.destroyed).toBe(false);
    });

    it('destroy permanently disables the target', () => {
        const el = document.createElement('div');
        const target = new DOMElementViewTarget(el);

        target.destroy();
        expect(target.destroyed).toBe(true);

        expect(() => target.prepare(mockRoute)).toThrow();
        expect(() => target.commit(document.createElement('div'), {}, mockRoute)).toThrow();
        expect(target.clear()).toBeUndefined();
    });

    it('prepare throws after destroy', () => {
        const el = document.createElement('div');
        const target = new DOMElementViewTarget(el);

        target.destroy();
        expect(() => target.prepare(mockRoute)).toThrow('destroyed');
    });

    it('commit throws after destroy', () => {
        const el = document.createElement('div');
        const target = new DOMElementViewTarget(el);

        target.destroy();
        expect(() => target.commit(document.createElement('div'), {}, mockRoute)).toThrow('destroyed');
    });

    it('likeDOMViewTarget detects valid target', () => {
        const el = document.createElement('div');
        const target = new DOMElementViewTarget(el);

        expect(likeDOMViewTarget(target)).toBe(true);
    });

    it('likeDOMViewTarget rejects null', () => {
        expect(likeDOMViewTarget(null)).toBe(false);
    });

    it('likeDOMViewTarget rejects plain objects', () => {
        expect(likeDOMViewTarget({})).toBe(false);
    });

    it('commit re-uses a single matching model-aware element and updates its model', () => {
        const el = document.createElement('div');
        el.innerHTML = '<existing-el></existing-el>';
        const existing = el.firstElementChild as HTMLElement;
        const target = new DOMElementViewTarget(el);

        target.commit(document.createElement('existing-el'), { updated: true }, mockRoute);

        expect(el.children.length).toBe(1);
        expect(el.firstElementChild).toBe(existing);
        expect((existing as Element & { model?: unknown }).model).toEqual({ updated: true });
    });

    it('commit replaces a non-matching single child', () => {
        const el = document.createElement('div');
        el.innerHTML = '<other-el></other-el>';
        const target = new DOMElementViewTarget(el);

        target.commit(document.createElement('new-el'), {}, mockRoute);

        expect(el.children.length).toBe(1);
        expect((el.children[0] as HTMLElement).tagName.toLowerCase()).toBe('new-el');
    });

    it('commit clears and appends when multiple children exist', () => {
        const el = document.createElement('div');
        el.innerHTML = '<a></a><b></b>';
        const target = new DOMElementViewTarget(el);

        target.commit(document.createElement('my-view'), {}, mockRoute);

        expect(el.children.length).toBe(1);
        expect((el.children[0] as HTMLElement).tagName.toLowerCase()).toBe('my-view');
    });
});

// ── WebComponentView ──────────────────────────────────────────────

describe('WebComponentView', () => {
    it('creates a view with tag name', () => {
        const view = new WebComponentView('my-component');
        expect(view.tagName).toBe('my-component');
    });
});
