/**
 * Application-context hierarchy: identity, parent/child links, and paths.
 *
 * This layer owns context partitioning — the stable id and name, the parent
 * link, and the ordered child list. Content, environment, and lifecycle
 * layers build on top; `newChild()` stays on the concrete class because it
 * constructs the concrete context type.
 */
import { JSONObject } from '@ndigo/core';
import { DefaultFactory, Factory } from '@ndigo/factory';
import { ApplicationContext } from './context-interfaces';
import { AsEventEmitter } from './event-emitter';
import { AsModuleResourceLoader } from './resource';
import { defineProperty } from './context-shared';

let uuid = 0;

/**
 * Base context layer that manages identity and the parent/child hierarchy.
 */
export abstract class AbstractContextHierarchy extends AsEventEmitter(AsModuleResourceLoader(DefaultFactory)) {
    #children: ApplicationContext[];
    #id: number;
    #name: string;
    #parent: ApplicationContext | null;

    /** Timestamp when the context was created. */
    createdTimestamp!: number;

    /**
     * Creates a new hierarchy layer.
     *
     * @param name - The optional context name.
     */
    constructor(name?: string) {
        super();

        this.#children = [];
        this.#id = 0;
        this.#name = name ?? '';
        this.#parent = null;

        this.setId(++uuid);

        defineProperty(this, 'createdTimestamp', {
            value: Date.now(),
            configurable: true,
            enumerable: false,
            writable: false,
        });
        defineProperty(this, 'root', {
            value: this,
            configurable: true,
            enumerable: false,
            writable: false,
        });
    }

    /**
     * The direct child contexts.
     */
    get children(): readonly ApplicationContext[] {
        return this.#children;
    }

    /**
     * The stable identifier assigned at construction.
     */
    get id(): number {
        return this.#id;
    }

    /**
     * The configured context name.
     */
    get name(): string {
        return this.#name;
    }

    /**
     * The current parent context.
     */
    get parent(): ApplicationContext | null {
        return this.#parent;
    }

    /**
     * The slash-delimited hierarchy path from the root to this context.
     */
    get path(): string {
        const path: string[] = [];

        // eslint-disable-next-line no-unused-expressions -- guarded dispatch: include name only when present
        this.name && path.unshift(this.name);

        let parent = this.parent;
        while (parent) {
            path.unshift(parent.name);
            parent = parent.parent;
        }

        return path.join('/');
    }

    /**
     * Creates and attaches a child context.
     *
     * Declared here so every upper layer sees the complete context contract;
     * the concrete class implements it because it constructs the concrete
     * context type.
     *
     * @param name - The optional context name.
     * @param data - Optional initial child data.
     * @returns The created child application context.
     */
    abstract newChild(name?: string, data?: JSONObject): ApplicationContext;

    /**
     * Returns whether the given context is a direct child.
     *
     * @param node - The application context to check for.
     * @returns `true` when the context is a child, false otherwise.
     */
    hasChild(node: ApplicationContext): boolean {
        return this.#children.includes(node);
    }

    /**
     * Removes a child from the direct child list.
     *
     * @param node - The child application context to remove.
     * @returns `true` when the child was successfully removed, false otherwise.
     */
    removeChild(node: ApplicationContext): boolean {
        const index = this.#children.indexOf(node);

        if (index === -1) {
            return false;
        }

        this.#children.splice(index, 1);
        return true;
    }

    /**
     * Updates the identifier assigned to this context.
     * @param id - The id.
     */
    setId(id: number): void {
        this.#id = id;
    }

    /**
     * Updates the context name.
     * @param name - The name.
     */
    setName(name: string): void {
        this.#name = name;
    }

    /**
     * Reassigns the parent context and keeps the child list in sync.
     * @param parent - The parent context.
     */
    setParent(parent: ApplicationContext): void {
        // The layer is instantiated only as part of the final context type;
        // the static type of `this` is narrower than that contract.
        const self = this as unknown as ApplicationContext;

        if (this.#parent instanceof AbstractContextHierarchy) {
            this.#parent.removeChild(self);
        }

        this.#parent = parent;

        if (parent instanceof AbstractContextHierarchy && !parent.hasChild(self)) {
            parent.#children.push(self);
        }

        // Wire the factory parent chain so getValue/hasValue walk up through context hierarchy
        super.setParent(parent as Factory);

        defineProperty(this, 'root', {
            value: this.#resolveRoot(),
            configurable: true,
            enumerable: false,
            writable: false,
        });
    }

    #resolveRoot(): ApplicationContext {
        // The layer is instantiated only as part of the final context type;
        // the static type of `this` is narrower than that contract.
        let root = this as unknown as ApplicationContext;

        while (root.parent) {
            root = root.parent;
        }

        return root;
    }
}
