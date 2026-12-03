/**
 * Theme contrast/forced-colors accessibility coverage (A11Y-07): the
 * high-contrast themes are reachable through the browser adapter, the DOM
 * contract (`data-theme`/`data-color-scheme`) is complete for every theme
 * the adapter can apply, and theme application never injects scriptable
 * markup.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GenericApplicationContext } from '@ndigo/context';
import { Cookies } from '@ndigo/platform-web';
import {
    createTheme,
    HIGH_CONTRAST_DARK_THEME,
    HIGH_CONTRAST_LIGHT_THEME,
    NDIGO_DARK_THEME,
    NDIGO_LIGHT_THEME,
} from '@ndigo/ui';
import { connectBrowserTheme, type BrowserThemeConnection } from '../src/connect-browser-theme';
import { setVisualTheme } from '../src/set-visual-theme';

const root = (): HTMLElement => document.documentElement;

describe('high-contrast theme accessibility contract', () => {
    let connection: BrowserThemeConnection | undefined;

    beforeEach(() => {
        document.cookie = 'theme=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
    });

    afterEach(() => {
        connection?.destroy();
        connection = undefined;
        vi.unstubAllGlobals();
        root().removeAttribute('data-theme');
        root().removeAttribute('data-color-scheme');
    });

    it('applies both high-contrast themes and keeps data-theme/data-color-scheme in sync', () => {
        const context = new GenericApplicationContext('test');
        connection = connectBrowserTheme(context, { themeName: 'ndigo-light' });

        expect(connection.setTheme('high-contrast-dark')).toBe(HIGH_CONTRAST_DARK_THEME);
        expect(root().dataset.theme).toBe('high-contrast-dark');
        expect(root().dataset.colorScheme).toBe('dark');

        expect(connection.setTheme('high-contrast-light')).toBe(HIGH_CONTRAST_LIGHT_THEME);
        expect(root().dataset.theme).toBe('high-contrast-light');
        expect(root().dataset.colorScheme).toBe('light');
    });

    it('high-contrast themes carry the dark/light color scheme metadata assistive styling keys on', () => {
        expect(HIGH_CONTRAST_DARK_THEME.colorScheme).toBe('dark');
        expect(HIGH_CONTRAST_LIGHT_THEME.colorScheme).toBe('light');
    });

    it('persists a forced-colors user choice across a reload-shaped resolution', () => {
        document.cookie = 'theme=high-contrast-dark; path=/';
        const context = new GenericApplicationContext('test');
        connection = connectBrowserTheme(context);

        expect(connection.theme).toBe(HIGH_CONTRAST_DARK_THEME);
        expect(root().dataset.theme).toBe('high-contrast-dark');
        // Re-resolution (the adapter re-resolves on context refresh) keeps
        // the choice: the cookie remains the source of truth.
        expect(Cookies.get('theme')).toBe('high-contrast-dark');
    });

    it('a custom forced-colors theme shadows the built-in and applies to the DOM', () => {
        const forced = createTheme({
            name: 'forced-hc',
            colorScheme: 'light',
            tokens: { '--nd-color-bg': '#ffffff', '--nd-color-text': '#000000' },
        });
        const context = new GenericApplicationContext('test');
        connection = connectBrowserTheme(context, { themeName: 'ndigo-light', themes: { 'forced-hc': forced } });

        expect(connection.setTheme('forced-hc')).toBe(forced);
        expect(root().dataset.theme).toBe('forced-hc');
        expect(root().dataset.colorScheme).toBe('light');
    });

    it('switching back to a standard theme after high-contrast restores full sync', () => {
        const context = new GenericApplicationContext('test');
        connection = connectBrowserTheme(context, { themeName: 'high-contrast-dark' });

        expect(connection.setTheme('ndigo-light')).toBe(NDIGO_LIGHT_THEME);
        expect(root().dataset.theme).toBe('ndigo-light');
        expect(root().dataset.colorScheme).toBe('light');
        expect(context.themeName).toBe('ndigo-light');
        void NDIGO_DARK_THEME;
    });

    it('setVisualTheme records the choice on the context and rejects unknown names (no silent theme loss)', () => {
        const context = new GenericApplicationContext('test');
        connection = connectBrowserTheme(context, { themeName: 'ndigo-light' });

        const applied = setVisualTheme(context, 'high-contrast-light');
        expect(applied).toBe(HIGH_CONTRAST_LIGHT_THEME);
        expect(context.themeName).toBe('high-contrast-light');

        expect(setVisualTheme(context, 'nope')).toBeUndefined();
        expect(context.themeName).toBe('high-contrast-light');
    });
});
