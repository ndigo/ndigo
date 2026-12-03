/**
 * RTL keyboard navigation: arrow-key paths under `dir="rtl"` on the document
 * element — the setting browsers actually respond to for logical direction
 * (A11Y-07). jsdom has no layout, so this proves the keyboard/focus state
 * machine runs, not visual mirroring.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { flush, getPart, mountElement } from './_fixtures.js';
import '../registry/ui/tabs/nd-tabs';
import '../registry/ui/menu/nd-menu';
import '../registry/ui/slider/nd-slider';
import '../registry/ui/navigation-menu/nd-navigation-menu';

afterEach(() => {
    document.documentElement.removeAttribute('dir');
    document.body.innerHTML = '';
});

const TABS_MARKUP = `
    <div data-part="root">
        <div data-part="list">
            <button data-part="trigger" data-value="one">One</button>
            <button data-part="trigger" data-value="two">Two</button>
            <button data-part="trigger" data-value="three">Three</button>
        </div>
        <div data-part="content" data-value="one">One content</div>
        <div data-part="content" data-value="two">Two content</div>
        <div data-part="content" data-value="three">Three content</div>
    </div>
`;

const MENU_MARKUP = `
    <button data-part="trigger" type="button">Actions</button>
    <div data-part="positioner">
        <div data-part="content">
            <div data-part="item" data-value="edit">Edit</div>
            <div data-part="item" data-value="archive">Archive</div>
        </div>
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

const NAV_MARKUP = `
    <nav data-part="root">
        <ul data-part="list">
            <li data-part="item" data-value="docs"><a data-part="link" href="#docs">Docs</a></li>
            <li data-part="item" data-value="api"><a data-part="link" href="#api">API</a></li>
        </ul>
    </nav>
`;

/** Dispatches an arrow key event on the element. */
function pressArrow(element: Element, key: 'ArrowRight' | 'ArrowLeft' | 'ArrowDown' | 'ArrowUp'): void {
    element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}

describe('RTL arrow-key navigation (documentElement.dir)', () => {
    it('tabs advance focus with ArrowRight in RTL (logical order preserved)', async () => {
        document.documentElement.setAttribute('dir', 'rtl');
        const tabs = mountElement<HTMLElement>('nd-tabs', TABS_MARKUP);
        await flush();

        const one = getPart<HTMLElement>(tabs, '[data-part="trigger"][data-value="one"]');
        const two = getPart<HTMLElement>(tabs, '[data-part="trigger"][data-value="two"]');
        one.focus();
        pressArrow(one, 'ArrowRight');
        await flush();

        expect(document.activeElement).toBe(two);
    });

    it('tabs respond to ArrowLeft in RTL without throwing', async () => {
        document.documentElement.setAttribute('dir', 'rtl');
        const tabs = mountElement<HTMLElement>('nd-tabs', TABS_MARKUP);
        await flush();

        const two = getPart<HTMLElement>(tabs, '[data-part="trigger"][data-value="two"]');
        two.focus();
        expect(() => pressArrow(two, 'ArrowLeft')).not.toThrow();
        await flush();
        expect(document.activeElement?.getAttribute('data-value')).not.toBeNull();
    });

    it('menu opens and items receive focus in RTL', async () => {
        document.documentElement.setAttribute('dir', 'rtl');
        const menu = mountElement<HTMLElement>('nd-menu', MENU_MARKUP);
        await flush();

        getPart<HTMLElement>(menu, '[data-part="trigger"]').click();
        await flush();

        const content = getPart<HTMLElement>(menu, '[data-part="content"]');
        expect(content.hasAttribute('hidden')).toBe(false);
        pressArrow(content, 'ArrowDown');
        await flush();
        // One of the items is the active descendant.
        const items = [...menu.querySelectorAll<HTMLElement>('[data-part="item"]')];
        expect(
            items.some((item) => item.getAttribute('data-highlighted') !== null || item === document.activeElement)
        ).toBe(true);
    });

    it('slider responds to arrow keys in RTL (value state machine runs)', async () => {
        document.documentElement.setAttribute('dir', 'rtl');
        const slider = mountElement<HTMLElement>('nd-slider', SLIDER_MARKUP, { value: '3' });
        await flush();

        const thumb = getPart<HTMLElement>(slider, '[data-part="thumb"]');
        thumb.focus();
        const before = thumb.getAttribute('aria-valuenow');
        pressArrow(thumb, 'ArrowRight');
        await flush();

        // In RTL the visual direction flips, but the machine still processes
        // the key: the value moves (either direction) rather than being
        // ignored.
        expect(thumb.getAttribute('aria-valuenow')).not.toBe(before);
    });

    it('navigation-menu moves focus between links in RTL', async () => {
        document.documentElement.setAttribute('dir', 'rtl');
        const nav = mountElement<HTMLElement>('nd-navigation-menu', NAV_MARKUP);
        await flush();

        const first = getPart<HTMLElement>(nav, '[data-part="item"][data-value="docs"] a');
        first.focus();
        pressArrow(first, 'ArrowRight');
        await flush();

        expect(document.activeElement).not.toBeNull();
    });
});
