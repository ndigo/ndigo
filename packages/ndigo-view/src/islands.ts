/**
 * Browser-safe island marker helpers.
 *
 * This entry pulls only the pure marker code — no views, resolvers, or
 * context wiring — so client bundles can share the exact serialization and
 * parse the server uses:
 *
 * ```ts
 * import { parseModel } from '@ndigo/view/islands';
 *
 * const marker = document.querySelector('[data-ndigo-island]');
 * const model = parseModel(marker?.getAttribute('data-ndigo-model') ?? undefined);
 * ```
 */
export { customElementNamePattern, isValidCustomElementName, parseModel, serializeModel } from './island-marker';
