/**
 * The platform's default error-resolver chain, as one export.
 *
 * `NodeAutoConfiguration` registers this chain by default. An application
 * that customizes one link — a subclass of `MetadataErrorResolver`, say —
 * builds its own `errorResolvers()` entry from these instances instead of
 * re-declaring the whole list, so later platform resolvers are never missed.
 */
import { MetadataErrorResolver, type RouteErrorResolver } from '@ndigo/dispatcher';

import { NodeLastResortErrorResolver } from './last-resort-error-resolver';
import { NodeParameterBindingErrorResolver } from './parameter-binding-error-resolver';

/**
 * Creates the default error-resolver chain: parameter-binding problems →
 * mapped `@errorMapping` handlers → the last-resort problem document.
 *
 * Fresh instances per call — the chain is per application, and the resolvers
 * carry context state (`ApplicationContextAware`), so sharing one list
 * across contexts would leak wiring between them.
 *
 * @returns The ordered default chain.
 *
 * @example
 * ```ts
 * import { MetadataErrorResolver } from '@ndigo/dispatcher';
 * import { createDefaultErrorResolvers } from '@ndigo/platform-node';
 *
 * class MyMetadataErrorResolver extends MetadataErrorResolver {}
 * const resolvers = createDefaultErrorResolvers().map((resolver) =>
 *     resolver instanceof MetadataErrorResolver ? new MyMetadataErrorResolver() : resolver
 * );
 * ```
 */
export function createDefaultErrorResolvers(): RouteErrorResolver[] {
    return [new NodeParameterBindingErrorResolver(), new MetadataErrorResolver(), new NodeLastResortErrorResolver()];
}
