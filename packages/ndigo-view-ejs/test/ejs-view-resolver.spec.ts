/**
 * EJSViewResolver: path framing and option forwarding.
 */
import { describe, expect, test } from 'vitest';
import { PathRoute } from '@ndigo/router';
import { EJSView } from '../src/ejs-view';
import { EJSViewResolver } from '../src/ejs-view-resolver';

describe('EJSViewResolver', () => {
    test('forwards an inline template option to the resolved view', async () => {
        const resolver = new EJSViewResolver({ template: '<h1>Hello <%= name %></h1>' });

        const view = (await resolver.resolveViewName('home')) as EJSView;

        expect(view).toBeInstanceOf(EJSView);
        // Pre-fix the resolver dropped `template` and the view fell back to a
        // path lookup with no loader.
        const rendered = await view.renderTo({ name: 'Ada' }, new PathRoute('/home'));
        expect(rendered.body).toContain('Hello Ada');
    });
});
