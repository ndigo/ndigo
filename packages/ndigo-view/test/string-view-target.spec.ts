/**
 * String-collecting view target.
 */
import { describe, test, expect } from 'vitest';
import { PathRoute } from '@ndigo/router';
import { StringViewTarget } from '../src/string-view-target';

describe('StringViewTarget', () => {
    const route = new PathRoute('/account');

    test('accumulates committed chunks in order', () => {
        const target = new StringViewTarget();

        target.prepare(route);
        target.commit('<h1>', {}, route);
        target.commit('Account</h1>', {}, route);

        expect(target.value).toBe('<h1>Account</h1>');
        expect(String(target)).toBe('<h1>Account</h1>');
    });

    test('clear resets the buffer', () => {
        const target = new StringViewTarget();
        target.commit('first', {}, route);
        target.clear();

        expect(target.value).toBe('');
    });

    test('rejects non-string output instead of stringifying it', () => {
        const target = new StringViewTarget();

        expect(() => target.commit({ tagName: 'div' }, {}, route)).toThrow(TypeError);
        expect(target.value).toBe('');
    });

    test('renders an island marker to a string', async () => {
        const { IslandView } = await import('../src/island-view');
        const target = new StringViewTarget();

        await new IslandView('todo-app').render({ items: [] }, route, target);

        expect(target.value).toContain('<todo-app data-ndigo-island');
        expect(target.value).toContain('data-ndigo-model=');
    });
});
