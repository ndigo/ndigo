/**
 * `@tagMapping` decorator metadata for custom-element tags.
 *
 * The decorator declares the tag through the shared annotation primitives; the
 * imperative helpers exist so framework code can set and clear a mapping on a
 * class it did not decorate.
 */
import '@tsmetadata/polyfill';
import { classAnnotation, IllegalStateError, type Constructable } from '@ndigo/core';

/**
 * `@tagMapping` annotation key: the custom-element name declared for a class.
 */
const tagMappingOf = classAnnotation<string>('tag:mapping', { advised: false });

/**
 * Registers a custom element name and stores it in decorator metadata.
 *
 * The decorator also defines the element immediately so the class can be
 * instantiated through the browser's custom elements registry.
 *
 * @param tagName - The custom element tag name to associate with the class.
 * @returns A class decorator that records and registers the tag name.
 *
 * @example
 * ```ts
 * @tagMapping('todo-item')
 * class TodoItemElement extends HTMLElement {}
 * ```
 */
export const tagMapping = Object.assign(
    (tagName: string) =>
        <T extends Constructable<HTMLElement>>(target: T, context: ClassDecoratorContext): T => {
            tagMappingOf(tagName)(target, context);
            // Re-evaluating the same module must stay a no-op; a different
            // class claiming the tag is a real conflict worth naming. After
            // `vi.resetModules()` the re-imported class is a new constructor
            // with the same name, so a same-name registration is treated as a
            // re-evaluation: the first class stays registered (customElements
            // cannot redefine a name).
            const existing = customElements.get(tagName);
            if (existing === undefined) {
                customElements.define(tagName, target as unknown as CustomElementConstructor);
            } else if (existing !== (target as unknown) && existing.name !== target.name) {
                throw new IllegalStateError(
                    `Cannot map <${tagName}> to ${target.name}: already registered by ${existing.name}`
                );
            }
            return target;
        },
    {
        /**
         * Writes a tag mapping to the target's metadata.
         *
         * @param value - The tag name to store.
         * @param target - The decorated class or an instance of it.
         */
        define(value: string, target: unknown): void {
            tagMappingOf.define(target, value);
        },

        /**
         * Removes any stored tag mapping from the target's metadata.
         *
         * @param target - The class or instance to clear.
         */
        delete(target: unknown): void {
            tagMappingOf.delete(target);
        },

        /**
         * Reads the stored tag mapping for a target.
         *
         * @param target - The decorated class or an instance of it.
         * @returns The tag name, or `undefined` when none has been recorded.
         */
        get(target: unknown): string | undefined {
            return tagMappingOf.of(target);
        },

        /**
         * Tests whether a target has a stored tag mapping.
         *
         * @param target - The decorated class or an instance of it.
         * @returns `true` when a tag mapping is present.
         */
        has(target: unknown): boolean {
            return tagMappingOf.has(target);
        },
    }
);
