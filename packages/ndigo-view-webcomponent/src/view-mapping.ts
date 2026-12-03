/**
 * `@viewMapping` decorator metadata for view-to-tag mappings.
 *
 * The decorator declares the mapping through the shared annotation
 * primitives; the imperative helpers exist so framework code can set and
 * clear a mapping on a class it did not decorate.
 */
import '@tsmetadata/polyfill';
import { classAnnotation, type Constructable } from '@ndigo/core';

/**
 * `@viewMapping` annotation key: the view name declared for a class.
 */
const viewMappingOf = classAnnotation<string>('view:mapping', { advised: false });

/**
 * Registers a view name in decorator metadata for later lookup.
 *
 * @param viewName - The view name to associate with the decorated class.
 * @returns A class decorator that records the view name.
 *
 * @example
 * ```ts
 * @viewMapping('todo-list')
 * class TodoListView {}
 * ```
 */
export const viewMapping = Object.assign(
    (viewName: string) =>
        <T extends Constructable>(target: T, context: ClassDecoratorContext): T => {
            viewMappingOf(viewName)(target, context);
            return target;
        },
    {
        /**
         * Writes a view mapping to the target's metadata.
         *
         * @param value - The view name to store.
         * @param target - The decorated class or an instance of it.
         */
        define(value: string, target: unknown): void {
            viewMappingOf.define(target, value);
        },

        /**
         * Removes any stored view mapping from the target's metadata.
         *
         * @param target - The class or instance to clear.
         */
        delete(target: unknown): void {
            viewMappingOf.delete(target);
        },

        /**
         * Reads the stored view mapping for a target.
         *
         * @param target - The decorated class or an instance of it.
         * @returns The view name, or `undefined` when none has been recorded.
         */
        get(target: unknown): string | undefined {
            return viewMappingOf.of(target);
        },

        /**
         * Tests whether a target has a stored view mapping.
         *
         * @param target - The decorated class or an instance of it.
         * @returns `true` when a view mapping is present.
         */
        has(target: unknown): boolean {
            return viewMappingOf.has(target);
        },
    }
);
