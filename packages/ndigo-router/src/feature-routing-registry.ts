/**
 * Feature route partitions and activation policy.
 */
import type { FeatureMetricRecorder } from '@ndigo/core';

export type { FeatureMetricRecorder } from '@ndigo/core';
import { Route } from './route';
import { PartitionRouter } from './partition-router';

/**
 * Defines the policy for how features are activated within the `FeatureRoutingRegistry`.
 * - `'tracked'`: Allows multiple features to be active, tracking each one.
 * - `'exclusive'`: Only one feature can be active at a time; activating a new feature deactivates the previous one.
 *
 * @example
 * ```ts
 * type _Alias = FeatureActivationPolicy;
 * ```
 */
export type FeatureActivationPolicy = 'tracked' | 'exclusive';

/**
 * Options for configuring the `FeatureRoutingRegistry`.
 *
 * @example
 * ```ts
 * const options: FeatureRoutingRegistryOptions = { mountPolicy: 'preserve' };
 * ```
 */
export interface FeatureRoutingRegistryOptions {
    /** Feature activation policy; defaults to `'tracked'`. */
    activationPolicy?: FeatureActivationPolicy;
    /** Records feature activation metrics. */
    metricRecorder?: FeatureMetricRecorder;
}

/**
 * Defines the structure for registering a feature with the `FeatureRoutingRegistry`.
 *
 * @example
 * ```ts
 * const reg: FeatureRouteRegistration = { prefix: '/users', callback: (route) => {} };
 * ```
 */
export interface FeatureRouteRegistration {
    /** The feature name. */
    name: string;
    /** The URL prefix that activates the feature. */
    prefix: string;
    /** Invoked after the feature activates. */
    onActivate?: () => void;
    /** Invoked after the feature deactivates. */
    onDeactivate?: () => void;
    /** Receives the feature-local route. */
    onRoute: (route: Route) => void;
}

/**
 * Manages the registration and activation of features based on routing.
 * It allows features to be mounted at specific URL prefixes and provides policies for feature activation.
 *
 * @example
 * ```ts
 * import { FeatureRoutingRegistry } from '@ndigo/router';
 *
 * const registry = new FeatureRoutingRegistry();
 * registry.registerFeature({
 *     name: 'users',
 *     prefix: '/users',
 *     onRoute: (route) => console.log(`feature route: ${route}`),
 * });
 *
 * console.log(registry.navigate('/users/42')); // true
 * console.log(registry.activeFeatureName); // 'users'
 * ```
 */
export class FeatureRoutingRegistry {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "FeatureRoutingRegistry".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object FeatureRoutingRegistry]"
     */
    get [Symbol.toStringTag](): string {
        return 'FeatureRoutingRegistry';
    }

    #activationPolicy: FeatureActivationPolicy;
    #activeFeatureName?: string;
    #activated: Set<string>;
    #featureMap: Map<string, FeatureRouteRegistration>;
    #metricRecorder?: FeatureMetricRecorder;
    #partitionRouter: PartitionRouter;

    /**
     * Gets the name of the currently active feature.
     * @returns The name of the active feature, or `undefined` if no feature is active.
     */
    get activeFeatureName(): string | undefined {
        return this.#activeFeatureName;
    }

    /**
     * Gets the underlying `PartitionRouter` instance used by the registry.
     * @returns The `PartitionRouter` instance.
     */
    get partitionRouter(): PartitionRouter {
        return this.#partitionRouter;
    }

    /**
     * Creates an instance of `FeatureRoutingRegistry`.
     * @param partitionRouter - The `PartitionRouter` instance to use for routing. Defaults to a new `PartitionRouter`.
     * @param options - Configuration options for the registry.
     */
    constructor(partitionRouter: PartitionRouter = new PartitionRouter(), options: FeatureRoutingRegistryOptions = {}) {
        this.#activationPolicy = options.activationPolicy ?? 'tracked';
        this.#activeFeatureName = undefined;
        this.#activated = new Set();
        this.#featureMap = new Map();
        this.#metricRecorder = options.metricRecorder;
        this.#partitionRouter = partitionRouter;
    }

    /**
     * Registers a new feature with the routing registry.
     * Each feature is associated with a unique name and a URL prefix.
     * @param feature - The `FeatureRouteRegistration` object containing feature details and callbacks.
     * @returns The current `FeatureRoutingRegistry` instance for chaining.
     * @throws If a feature with the same name is already registered,
     *   or another feature already occupies the same route prefix.
     */
    registerFeature(feature: FeatureRouteRegistration): this {
        if (this.#featureMap.has(feature.name)) {
            throw new TypeError(`Feature '${feature.name}' is already registered`);
        }

        // Mount first: a duplicate-prefix TypeError from the partition router
        // must not leave a feature registered without a mount behind.
        this.#partitionRouter.mount(feature.prefix, (route) => {
            this.#activate(feature.name);
            this.#recordCounter(feature.name, 'routeHandledCount');
            feature.onRoute(route);
        });
        this.#featureMap.set(feature.name, feature);
        this.#recordCounter(feature.name, 'registeredCount');

        return this;
    }

    /**
     * Explicitly sets a feature as active by its name.
     * This will trigger the activation policy (e.g., deactivating other features if policy is 'exclusive').
     * @param name - The name of the feature to activate.
     * @returns The current `FeatureRoutingRegistry` instance for chaining.
     * @throws If the specified feature name is not registered.
     */
    setActiveFeature(name: string): this {
        if (!this.#featureMap.has(name)) {
            throw new TypeError(`Feature '${name}' is not registered`);
        }

        this.#activate(name);

        return this;
    }

    /**
     * Removes a feature registration: deactivates it if active and unmounts
     * its route prefix so future navigation no longer matches.
     *
     * @param name - The registered feature name.
     * @returns `true` if a registration was removed.
     */
    unregister(name: string): boolean {
        const feature = this.#featureMap.get(name);

        if (!feature) {
            return false;
        }

        if (this.#activeFeatureName === name) {
            this.#deactivate(name);
            this.#activeFeatureName = undefined;
        }

        this.#featureMap.delete(name);
        this.#partitionRouter.unmount(feature.prefix);
        this.#recordCounter(name, 'unregisteredCount');

        return true;
    }

    /**
     * Navigates the underlying `PartitionRouter` to the given path.
     * If the navigation is not handled by any registered route, the currently active feature (if any) will be deactivated.
     * @param path - The path to navigate to.
     * @returns `true` if the navigation was handled by a registered route, `false` otherwise.
     */
    navigate(path: string): boolean {
        const handled = this.#partitionRouter.navigate(path);

        if (!handled) {
            this.#deactivate(this.#activeFeatureName);
            this.#activeFeatureName = undefined;
        }

        return handled;
    }

    /**
     * Refreshes the routing by calling `refresh` on the underlying `PartitionRouter`.
     * This can re-evaluate the current URL against registered routes.
     */
    refresh(): void {
        this.#partitionRouter.refresh();
    }

    #activate(name: string): void {
        if (this.#activeFeatureName === name) {
            return;
        }

        if (this.#activationPolicy === 'exclusive') {
            this.#deactivateAllExcept(name);
        } else {
            this.#deactivate(this.#activeFeatureName);
        }

        this.#activeFeatureName = name;
        this.#activated.add(name);
        this.#recordCounter(name, 'activateCount');
        this.#metricRecorder?.setGauge?.(name, `${name}.isActive`, 1);
        this.#featureMap.get(name)?.onActivate?.();
    }

    #deactivateAllExcept(name: string): void {
        // Only features that were actually activated are deactivated — a
        // registered-but-never-activated feature must not receive
        // `onDeactivate` (or be counted as deactivated). Deleting the current
        // element while iterating a Set is safe, so `#deactivate` may mutate it.
        for (const featureName of this.#activated) {
            if (featureName !== name) {
                this.#deactivate(featureName);
            }
        }
    }

    #deactivate(name?: string): void {
        if (!name) {
            return;
        }

        this.#activated.delete(name);
        this.#recordCounter(name, 'deactivateCount');
        this.#metricRecorder?.setGauge?.(name, `${name}.isActive`, 0);
        this.#featureMap.get(name)?.onDeactivate?.();
    }

    #recordCounter(feature: string, metricName: string): void {
        this.#metricRecorder?.incrementCounter(feature, `${feature}.${metricName}`);
    }
}
