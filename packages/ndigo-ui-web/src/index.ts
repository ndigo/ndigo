/**
 * Browser theme adapter for Ndigo UI — applies negotiated themes and persists
 * the user's choice.
 *
 * @example
 * ```ts
 * import { connectBrowserTheme, setVisualTheme } from '@ndigo/ui-web';
 * import { GenericApplicationContext } from '@ndigo/context';
 *
 * const context = new GenericApplicationContext('storefront');
 * const target = document.createElement('main');
 *
 * // Boot: install cookie-backed resolution and apply the seeded theme.
 * const connection = connectBrowserTheme(context, { target, cookieName: 'theme', themeName: 'ndigo-light' });
 * // Switch: persist false keeps the example free of cookie writes.
 * const applied = setVisualTheme(context, 'solarized-dark', { target, persist: false });
 *
 * console.log(connection.cookieName); // 'theme'
 * console.log(applied?.name); // 'solarized-dark'
 * console.log(target.dataset.theme); // 'solarized-dark'
 * console.log(context.themeName); // 'solarized-dark'
 * ```
 */
export { setVisualTheme } from './set-visual-theme.js';
export type { SetVisualThemeOptions, ThemeContextLike } from './set-visual-theme.js';
export { connectBrowserTheme } from './connect-browser-theme.js';
export type { BrowserThemeConnection, ConnectBrowserThemeOptions } from './connect-browser-theme.js';
