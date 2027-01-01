/**
 * Public API of `@ndigo/view` — view resolution, targets, and renderers.
 *
 * Provides view resolution, view targets, and renderer contracts for
 * content-negotiated responses.
 *
 * @example
 * ```ts
 * import {
 *     ContentNegotiationManager,
 *     ContentNegotiationViewResolver,
 *     FixedContentNegotiationStrategy,
 *     JSONView,
 * } from '@ndigo/view';
 * import { MediaTypes } from '@ndigo/core';
 * import { PathRoute } from '@ndigo/router';
 *
 * const strategy = new FixedContentNegotiationStrategy(MediaTypes.APPLICATION_JSON);
 * const manager = new ContentNegotiationManager([strategy]);
 * const resolver = new ContentNegotiationViewResolver(manager);
 * resolver.viewResolvers = [{ resolveViewName: async () => new JSONView() }];
 *
 * const view = await resolver.resolveViewName('report', undefined, new PathRoute('/reports'));
 * console.log(view?.mediaType?.toString()); // 'application/json;charset=UTF-8'
 * ```
 */
export * from './view.js';
export * from './view-mapping.js';
export * from './view-resolver.js';
export * from './view-target.js';
export * from './string-view-target.js';
export * from './view-targeter.js';
export * from './producer-view.js';
export * from './conditional-get.js';
export * from './conditional-json-view.js';
export * from './abstract-serializing-view.js';
export * from './json-view.js';
export * from './a2ui-view.js';
export * from './text-view.js';
export * from './csv-view.js';
export * from './octet-stream-view.js';
export * from './content-negotiation-view-resolver.js';
export * from './not-acceptable-error.js';
// Explicit, not `export *`: `customElementNamePattern` is resolver-internal
// (only `IslandViewResolver` uses the raw regex); consumers get the
// `isValidCustomElementName` predicate instead.
export { IslandView } from './island-view.js';
export type { IslandViewInit } from './island-view.js';
export { serializeModel, parseModel, isValidCustomElementName } from './island-marker.js';
export * from './island-view-resolver.js';
export * from './like-view.js';
