/**
 * Public API of `@ndigo/view-toon` — the TOON view technology.
 *
 * @example
 * ```ts
 * import { TOONView, toonViewResolver } from '@ndigo/view-toon';
 * import { PathRoute } from '@ndigo/router';
 *
 * const resolver = toonViewResolver('report');
 * const view = (await resolver.resolveViewName('report')) as TOONView;
 * const { body } = await view.renderTo({ title: 'Hello' }, new PathRoute('/report'));
 *
 * console.log(view instanceof TOONView); // true — the resolver produced a TOONView
 * console.log(view.mediaType?.toString()); // 'text/toon;charset=UTF-8'
 * console.log(body); // 'title: Hello'
 * ```
 */
export * from './toon-view.js';
export * from './toon-view-resolver.js';
export * from './toon-encode.js';
