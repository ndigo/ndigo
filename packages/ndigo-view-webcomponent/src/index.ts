/**
 * Public API of `@ndigo/view-webcomponent` — custom-element views.
 *
 * @example
 * ```ts
 * import { DOMElementViewTarget, WebComponentView } from '@ndigo/view-webcomponent';
 * import { PathRoute } from '@ndigo/router';
 *
 * const host = document.createElement('section');
 * const view = new WebComponentView('todo-app');
 * const target = new DOMElementViewTarget(host);
 *
 * await view.render({ items: [] }, new PathRoute('/todos'), target);
 *
 * console.log(target.container === host); // true — commits land in the host
 * console.log(host.innerHTML); // '<todo-app></todo-app>'
 * ```
 */
export * from './abstract-web-component';
export * from './ndigo-element';
export * from './engine';
export * from './shadow-root-view-target';
export * from './iframe-view-target';
export * from './form-associated';
export * from './tag-mapping';
export * from './view';
export * from './view-mapping';
export * from './web-component-view-resolver';
export * from './selector-view-targeter';
export * from './name-view-targeter';
export * from './route-view-targeter';
export * from './attribute-view-targeter';

export * from './hydrate';
export * from './webmcp';
