/**
 * Serves the application metadata document under `/info`.
 */
import { AsApplicationContextAware, type ApplicationContext } from '@ndigo/context';
import { Null } from '@ndigo/core';
import { getMapping, requestMapping } from '@ndigo/dispatcher';
import { ResponseEntity } from '@ndigo/platform-node';
import { InfoRegistry, type InfoDocument } from './info';
import { INFO_REGISTRY } from './info-registry-tokens';
import { isEndpointExposed } from './management-properties';

/**
 * Serves `/info`: the metadata document assembled by the context's
 * {@link InfoRegistry}.
 *
 * The endpoint is opt-in through the exposure model (`include: ['info']` or
 * `'*'`); a disabled endpoint answers `404`. Built-in contributors carry
 * runtime and framework facts, and an optional `build-info.json` adds the
 * application/git metadata. The payload never includes environment values or
 * configuration dumps — contributors are explicit about what they publish.
 *
 * @example
 * ```ts
 * import { GenericApplicationContext } from '@ndigo/context';
 * import { INFO_REGISTRY, InfoController, InfoRegistry } from '@ndigo/management';
 *
 * const registry = new InfoRegistry();
 * registry.register({ name: 'service', contribute: () => ({ service: { version: '1.2.3' } }) });
 * const context = new GenericApplicationContext('app');
 * context.setValue(INFO_REGISTRY, registry);
 *
 * const controller = new InfoController({ include: ['info'] });
 * controller.setApplicationContext(context);
 *
 * console.log(await controller.info()); // { service: { version: '1.2.3' } }
 * ```
 */
@requestMapping('/info')
export class InfoController extends AsApplicationContextAware(Null) {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "InfoController".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object InfoController]"
     */
    get [Symbol.toStringTag](): string {
        return 'InfoController';
    }

    /** The application context injected by the aware mixin. */
    readonly applicationContext!: ApplicationContext;
    readonly #exposure: { include?: string[]; exclude?: string[] };

    /**
     * Creates the `/info` controller.
     *
     * @param exposure - The programmatic exposure override;
     *   wins over the `management.*` source section.
     */
    constructor(exposure: { include?: string[]; exclude?: string[] } = {}) {
        super();
        this.#exposure = exposure;
    }

    /**
     * Returns the `/info` document.
     *
     * @returns The merged metadata document, or `404` when `info` is not
     *   exposed.
     */
    @getMapping('/')
    async info(): Promise<InfoDocument | ResponseEntity<void>> {
        if (!isEndpointExposed(this.applicationContext?.environment, this.#exposure, 'info')) {
            return ResponseEntity.notFound();
        }
        const registry = this.applicationContext?.getValue<InfoRegistry>(INFO_REGISTRY);
        return registry ? await registry.collect() : {};
    }
}
