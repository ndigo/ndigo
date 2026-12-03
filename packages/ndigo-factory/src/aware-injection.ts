/**
 * The aware-injection seam: owning packages declare which context
 * token feeds which setter on their `As*Aware` mixin, and the context
 * processor dispatches from that declaration instead of hard-coding
 * cross-package tokens.
 *
 * The contract lives here beside `ContextToken` — the shared IoC wiring
 * vocabulary both the owners and context already depend on — so neither side
 * grows a dependency on the other (the layer ranks forbid owners reaching up
 * to context).
 */
import { classAnnotation } from '@ndigo/core';
import { type ContextToken } from '@ndigo/factory';

/**
 * One declared aware binding: the owning package's typed token and the aware
 * contract's setter name. The token reference is compile-checked in the
 * owner — renaming it fails the owner's build, so injection can no longer be
 * disabled by a silent string rename.
 *
 * @example
 * ```ts
 * const binding: AwareInjectionBinding = { token: LOCK_DRIVER, setter: 'setLockDriver' };
 * ```
 */
export interface AwareInjectionBinding {
    /** The owning package's typed token; the injected value. */
    readonly token: ContextToken<unknown>;
    /** The aware contract's setter name (e.g. `setLockDriver`). */
    readonly setter: string;
}

/**
 * The declared-binding marker read (`awareInjectionSpec.of(value)`) by the
 * context processor. Declared through the `classAnnotation` primitive
 * so the write path stays metadata-only.
 */
export const awareInjectionSpec = classAnnotation<AwareInjectionBinding>('aware:injection', { advised: false });

/**
 * Declares the aware binding on an `As*Aware` mixin's class. The processor
 * reads the marker through the instance's prototype chain and injects
 * `context.getValue(token)` through `value[setter]` behind the usual
 * `hasValue` gate.
 *
 * @param binding - The token/setter pair.
 * @returns The class decorator.
 *
 * @example
 * ```ts
 * @awareInjection({ token: LOCK_DRIVER, setter: 'setLockDriver' })
 * class LockDriverAwareMixin extends AsAware(superclass) implements LockDriverAware { }
 * ```
 */
export function awareInjection(
    binding: AwareInjectionBinding
): (target: unknown, context: ClassDecoratorContext) => void {
    return awareInjectionSpec(binding);
}
