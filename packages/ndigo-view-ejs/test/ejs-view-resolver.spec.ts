/**
 * EJSViewResolver: path framing and option forwarding.
 */
import { describe, expect, test } from 'vitest';
import { InMemoryResourceLoader } from '@ndigo/context';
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

    test('honors the viewNames constructor option', async () => {
        // Pre-fix `viewNames` was documented as an option but only existed as a
        // post-construction property, so this option was silently ignored.
        const resolver = new EJSViewResolver({ template: '<p></p>', viewNames: ['allowed'] });

        expect(await resolver.resolveViewName('denied')).toBeNull();
        expect(await resolver.resolveViewName('allowed')).not.toBeNull();
    });

    test('misses a name whose template the loader does not have', async () => {
        // A composed chain needs EJS to fall through for names it cannot
        // render; claiming them and failing at render shadows later resolvers.
        const loader = new InMemoryResourceLoader().set('views/home.html', '<h1>Home</h1>');
        const resolver = new EJSViewResolver({ loader, prefix: 'views/', suffix: '.html' });

        expect(await resolver.resolveViewName('home')).not.toBeNull();
        expect(await resolver.resolveViewName('missing')).toBeNull();
    });

    test('keeps resolving an inline template even when the loader lacks the path', async () => {
        const loader = new InMemoryResourceLoader();
        const resolver = new EJSViewResolver({ loader, template: '<h1>Inline</h1>' });

        expect(await resolver.resolveViewName('nowhere')).not.toBeNull();
    });
});
