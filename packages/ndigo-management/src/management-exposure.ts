/**
 * Effective management endpoint exposure snapshot published for introspection
 * (`@ndigo/inspect` reads the `managementExposure` context entry) and
 * operators.
 */
import { AsApplicationContextAware, ContextToken, type ApplicationContext } from '@ndigo/context';
import { Null } from '@ndigo/core';
import { resolveExposureState, type ManagementEndpointExposure } from './management-properties';

/**
 * The effective exposure of the management surface: every known endpoint with
 * its root path and whether requests to it are served. Disabled endpoints
 * answer `404` per request even though their routes stay registered.
 *
 * @example
 * ```ts
 * const exposure: ManagementExposure = {
 *     endpoints: [{ id: 'health', path: '/health', exposed: true }],
 * };
 * ```
 */
export interface ManagementExposure {
    /** Every management endpoint, sorted by endpoint id. */
    readonly endpoints: readonly ManagementEndpointExposure[];
}

/**
 * Context token for the effective management exposure snapshot published by
 * `ManagementAutoConfiguration`. The runtime key is `managementExposure`;
 * `@ndigo/inspect` reads it structurally to report exposure in the manifest.
 *
 * @example
 * ```ts
 * const exposure = context.getValue<ManagementExposure>(MANAGEMENT_EXPOSURE);
 * console.log(exposure.endpoints);
 * ```
 */
export const MANAGEMENT_EXPOSURE = new ContextToken<ManagementExposure>('managementExposure');

/**
 * Exposure snapshot provider: resolves the effective state lazily against the
 * injected application environment on each read (so config refreshes are
 * reflected) with the programmatic exposure override applied.
 *
 * @internal
 *
 * @example
 * ```ts
 * const provider = new ManagementExposureProvider({ include: ['health'] });
 * console.log(provider.endpoints);
 * ```
 */
export class ManagementExposureProvider extends AsApplicationContextAware(Null) implements ManagementExposure {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "ManagementExposureProvider".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object ManagementExposureProvider]"
     */
    get [Symbol.toStringTag](): string {
        return 'ManagementExposureProvider';
    }

    /** The application context injected by the aware mixin. */
    readonly applicationContext!: ApplicationContext;
    readonly #options: { include?: string[]; exclude?: string[] } | undefined;

    /**
     * @param options - The programmatic exposure override from
     *   `ManagementAutoConfiguration` (wins over `management.*` config).
     */
    constructor(options?: { include?: string[]; exclude?: string[] }) {
        super();
        this.#options = options;
    }

    /**
     * The current effective exposure of every management endpoint, sorted by
     * endpoint id.
     */
    get endpoints(): readonly ManagementEndpointExposure[] {
        return resolveExposureState(this.applicationContext?.environment, this.#options);
    }
}
