/**
 * Entry-processor pipeline: applies processor hooks in construction,
 * initialization, and destruction order.
 */
import {
    EntryProcessor,
    likeConstructionAwareProcessor,
    likeDestructionAwareProcessor,
    likeInitializationAwareProcessor,
} from './entry-processor';

/**
 * Runs `processBeforeConstruction` in registration order.
 *
 * A `null` result is the documented "proceed with default construction"
 * sentinel. Other falsy values (`false`, `0`, `''`) are legitimate
 * replacements and are returned as-is.
 *
 * @param processors - The registered entry processors.
 * @param enabled - Whether any construction-aware processor is registered.
 * @param name - The name of the instance.
 * @param constructor - The constructor function.
 * @param argumentsList - Optional constructor arguments.
 * @returns The replacement instance, or `null` to construct normally.
 * @typeParam T - The type of the instance.
 */
export function applyProcessorsBeforeConstruction<T = unknown>(
    processors: readonly EntryProcessor[],
    enabled: boolean,
    name: string,
    constructor: Function,
    argumentsList: unknown[] = []
): T | null {
    let result: T | null = null;

    if (!enabled) {
        return result;
    }

    const length = processors.length;
    for (let index = 0; index < length; index++) {
        const processor = processors[index];
        if (likeConstructionAwareProcessor(processor) && processor.processBeforeConstruction) {
            result = processor.processBeforeConstruction<T>(name, constructor, argumentsList);
            if (result === null) {
                return result;
            }
        }
    }

    return result;
}

/**
 * Runs `processAfterConstruction` in registration order.
 *
 * @param processors - The registered entry processors.
 * @param enabled - Whether any construction-aware processor is registered.
 * @param name - The name of the instance.
 * @param instance - The constructed instance.
 * @returns `true` if properties should be populated, `false` otherwise.
 */
export function applyProcessorsAfterConstruction(
    processors: readonly EntryProcessor[],
    enabled: boolean,
    name: string,
    instance: unknown
): boolean {
    if (!enabled) {
        return true;
    }

    const length = processors.length;
    for (let index = 0; index < length; index++) {
        const processor = processors[index];
        if (likeConstructionAwareProcessor(processor)) {
            const populate = processor.processAfterConstruction?.(name, instance);
            if (populate === false) {
                return false;
            }
        }
    }

    return true;
}

/**
 * Collects the property descriptors contributed by `processProperties`.
 *
 * The last processor's result wins, matching registration-order application.
 *
 * @param processors - The registered entry processors.
 * @param enabled - Whether any construction-aware processor is registered.
 * @param properties - The property descriptors to process.
 * @param name - The name of the instance.
 * @param instance - The instance receiving the properties.
 * @returns The processed descriptors, or `undefined` when none were produced.
 * @typeParam T - The type of the instance.
 */
export function applyProcessProperties<T = unknown>(
    processors: readonly EntryProcessor[],
    enabled: boolean,
    properties: PropertyDescriptorMap,
    name: string,
    instance: T
): PropertyDescriptorMap | undefined {
    if (!enabled) {
        return undefined;
    }

    let processedProperties: PropertyDescriptorMap | undefined;
    const length = processors.length;
    for (let index = 0; index < length; index++) {
        const processor = processors[index];
        if (likeConstructionAwareProcessor(processor) && processor.processProperties) {
            processedProperties = processor.processProperties(properties, name, instance);
        }
    }

    return processedProperties;
}

/**
 * Runs `processBeforeInitialization` in registration order.
 *
 * @param processors - The registered entry processors.
 * @param enabled - Whether any initialization-aware processor is registered.
 * @param name - The name of the instance.
 * @param instance - The instance to initialize.
 * @returns The processed instance.
 * @typeParam T - The type of the instance.
 */
export function applyProcessorsBeforeInitialization<T>(
    processors: readonly EntryProcessor[],
    enabled: boolean,
    name: string,
    instance: T
): T {
    let result = instance;

    if (!enabled) {
        return result;
    }

    const length = processors.length;
    for (let index = 0; index < length; index++) {
        const processor = processors[index];
        if (likeInitializationAwareProcessor(processor) && processor.processBeforeInitialization) {
            const processed = processor.processBeforeInitialization(name, result);
            // `null` is the documented stop sentinel; other falsy values
            // (`false`, `0`, `''`) are legitimate processed instances and must
            // replace the running result.
            if (processed === null) {
                return result;
            }
            result = processed;
        }
    }

    return result;
}

/**
 * Runs `processAfterInitialization` in registration order.
 *
 * @param processors - The registered entry processors.
 * @param enabled - Whether any initialization-aware processor is registered.
 * @param name - The name of the instance.
 * @param instance - The initialized instance.
 * @returns The processed instance.
 * @typeParam T - The type of the instance.
 */
export function applyProcessorsAfterInitialization<T>(
    processors: readonly EntryProcessor[],
    enabled: boolean,
    name: string,
    instance: T
): T {
    let result = instance;

    if (!enabled) {
        return result;
    }

    const length = processors.length;
    for (let index = 0; index < length; index++) {
        const processor = processors[index];
        if (likeInitializationAwareProcessor(processor) && processor.processAfterInitialization) {
            const processed = processor.processAfterInitialization(name, result);
            // `null` is the documented stop sentinel; other falsy values
            // (`false`, `0`, `''`) are legitimate processed instances and must
            // replace the running result.
            if (processed === null) {
                return result;
            }
            result = processed;
        }
    }

    return result;
}

/**
 * Runs `processBeforeDestruction` in reverse registration order, mirroring
 * construction.
 *
 * @param processors - The registered entry processors.
 * @param enabled - Whether any destruction-aware processor is registered.
 * @param name - The name of the instance.
 * @param instance - The instance being released.
 */
export function applyProcessorsBeforeDestruction(
    processors: readonly EntryProcessor[],
    enabled: boolean,
    name: string,
    instance: unknown
): void {
    if (!enabled) {
        return;
    }

    for (let index = processors.length - 1; index >= 0; index--) {
        const processor = processors[index];
        if (likeDestructionAwareProcessor(processor) && processor.processBeforeDestruction) {
            processor.processBeforeDestruction(name, instance);
        }
    }
}
