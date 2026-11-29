/**
 * Server-side EJS template rendering expressed as an isomorphic Ndigo view.
 *
 * @example
 * ```ts
 * import { EJSView, EJSViewResolver } from '@ndigo/view-ejs';
 * import { PathRoute } from '@ndigo/router';
 *
 * const resolver = new EJSViewResolver({ prefix: 'views/', suffix: '.html' });
 * const view = (await resolver.resolveViewName('home')) as EJSView;
 * view.template = '<h1>Hello <%= name %></h1>';
 *
 * const { body } = await view.renderTo({ name: 'Ada' }, new PathRoute('/home'));
 *
 * console.log(view.path); // 'views/home.html'
 * console.log(body); // '<h1>Hello Ada</h1>'
 * ```
 */
export * from './ejs-template-engine';
export * from './ejs-view';
export * from './ejs-view-resolver';
