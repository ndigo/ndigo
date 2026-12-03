/**
 * Utility for managing DOM event listeners on a specific element.
 */
export class DOMEventBinder {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "DOMEventBinder".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object DOMEventBinder]"
     */
    get [Symbol.toStringTag](): string {
        return 'DOMEventBinder';
    }

    #element: EventTarget;
    #listeners: Map<string, EventListener> = new Map();

    /**
     * Creates a binder for the specified element.
     *
     * @param element - The element to bind events to.
     */
    constructor(element: EventTarget) {
        this.#element = element;
    }

    /**
     * Binds a listener to a DOM event.
     *
     * Re-binding the same handler is a no-op; binding a *different* handler
     * for an event replaces the previous one (removed first), so a handler
     * can never stack duplicate dispatches or leak the old listener.
     *
     * @param eventName - The name of the DOM event (e.g., 'click').
     * @param handler - The listener function.
     */
    bind(eventName: string, handler: EventListener): void {
        if (this.#listeners.get(eventName) === handler) {
            return;
        }
        const previous = this.#listeners.get(eventName);
        if (previous !== undefined) {
            this.#element.removeEventListener(eventName, previous);
        }
        this.#element.addEventListener(eventName, handler);
        this.#listeners.set(eventName, handler);
    }

    /**
     * Removes a specific listener from a DOM event.
     *
     * @param eventName - The name of the DOM event.
     */
    unbind(eventName: string): void {
        const handler = this.#listeners.get(eventName);
        if (handler) {
            this.#element.removeEventListener(eventName, handler);
            this.#listeners.delete(eventName);
        }
    }

    /**
     * Removes all listeners managed by this binder.
     */
    unbindAll(): void {
        this.#listeners.forEach((handler, eventName) => {
            this.#element.removeEventListener(eventName, handler);
        });
        this.#listeners.clear();
    }
}
