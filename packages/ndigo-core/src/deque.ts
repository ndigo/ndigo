/**
 * A double-ended queue with O(1) amortized push/pop on both ends.
 */
import { Serializable, JSONArray, serialize } from './serializable.js';
import { Equatable } from './equatable.js';

/**
 * A dynamic double-ended queue with O(1) amortized push/pop on both ends.
 *
 * Backed by a circular buffer that grows by doubling when full, so logical
 * capacity is unbounded (unlike {@link "ring-buffer".RingBuffer | RingBuffer}, which has a fixed cap).
 * Exact-size bounding is done by the caller (`if (deque.length > cap) deque.shift()`),
 * which is itself O(1).
 *
 * @example
 * ```ts
 * import { Deque } from '@ndigo/core';
 *
 * const deque = new Deque<number>();
 * deque.push(1).push(2);
 * deque.unshift(0);
 *
 * console.log(deque.toArray());   // [0, 1, 2]
 * console.log(deque.shift());     // 0
 * console.log(deque.pop());       // 2
 * console.log(deque.peekFront()); // 1
 * ```
 */

export class Deque<T> implements ArrayLike<T | undefined>, Iterable<T>, Serializable, Equatable<Deque<T>> {
    #capacity: number;
    #mask: number;
    #buffer: Array<T | undefined>;
    #head: number = 0;
    #size: number = 0;

    get [Symbol.toStringTag](): string {
        return 'Deque';
    }

    /**
     * Number of values in the deque.
     */
    get length(): number {
        return this.#size;
    }

    /**
     * Allocated slots before the buffer grows.
     */
    get capacity(): number {
        return this.#capacity;
    }

    constructor(capacity: number = 16) {
        let cap = Math.max(1, Math.floor(capacity || 16));
        // round up to power of two
        cap = 1 << Math.ceil(Math.log2(cap));
        this.#capacity = cap;
        this.#mask = cap - 1;
        this.#buffer = new Array(cap);
    }

    #grow(): void {
        const newCap = this.#capacity * 2;
        const newBuf: Array<T | undefined> = new Array(newCap);
        for (let i = 0; i < this.#size; i++) {
            newBuf[i] = this.#buffer[(this.#head + i) & this.#mask];
        }
        this.#buffer = newBuf;
        this.#capacity = newCap;
        this.#mask = newCap - 1;
        this.#head = 0;
    }

    /**
     * Appends a value to the back.
     *
     * @param value - The value to append.
     * @returns This deque, for chaining.
     */
    push(value: T): this {
        if (this.#size === this.#capacity) this.#grow();
        this.#buffer[(this.#head + this.#size) & this.#mask] = value;
        this.#size++;
        return this;
    }

    /**
     * Prepends a value to the front.
     *
     * @param value - The value to prepend.
     * @returns This deque, for chaining.
     */
    unshift(value: T): this {
        if (this.#size === this.#capacity) this.#grow();
        this.#head = (this.#head - 1 + this.#capacity) & this.#mask;
        this.#buffer[this.#head] = value;
        this.#size++;
        return this;
    }

    /**
     * Removes and returns the back value.
     *
     * @returns The back value, or `undefined` when the deque is empty.
     */
    pop(): T | undefined {
        if (this.#size === 0) return undefined;
        const idx = (this.#head + this.#size - 1) & this.#mask;
        const value = this.#buffer[idx];
        this.#buffer[idx] = undefined;
        this.#size--;
        return value;
    }

    /**
     * Removes and returns the front value.
     *
     * @returns The front value, or `undefined` when the deque is empty.
     */
    shift(): T | undefined {
        if (this.#size === 0) return undefined;
        const value = this.#buffer[this.#head];
        this.#buffer[this.#head] = undefined;
        this.#head = (this.#head + 1) & this.#mask;
        this.#size--;
        return value;
    }

    /**
     * Returns the front value without removing it.
     *
     * @returns The front value, or `undefined` when the deque is empty.
     */
    peekFront(): T | undefined {
        return this.#size === 0 ? undefined : this.#buffer[this.#head];
    }

    /**
     * Returns the back value without removing it.
     *
     * @returns The back value, or `undefined` when the deque is empty.
     */
    peekBack(): T | undefined {
        return this.#size === 0 ? undefined : this.#buffer[(this.#head + this.#size - 1) & this.#mask];
    }

    /**
     * Reads a value by position.
     *
     * @param index - Zero-based position from the front.
     * @returns The value at `index`, or `undefined` when out of range.
     */
    get(index: number): T | undefined {
        if (index < 0 || index >= this.#size) return undefined;
        return this.#buffer[(this.#head + index) & this.#mask];
    }

    [n: number]: T | undefined;

    /**
     * Removes every value, keeping the allocated capacity.
     */
    clear(): void {
        this.#buffer = new Array(this.#capacity);
        this.#head = 0;
        this.#size = 0;
    }

    /**
     * Removes the first occurrence of `value` (by `===`). O(n). Intended for
     * rare removals (e.g. promoting a cached entry to permanent storage).
     *
     * @param value - The value to remove.
     * @returns `true` when a value was removed.
     */
    remove(value: T): boolean {
        let index = -1;
        for (let i = 0; i < this.#size; i++) {
            if (this.get(i) === value) {
                index = i;
                break;
            }
        }
        if (index === -1) {
            return false;
        }
        const items = this.toArray();
        items.splice(index, 1);
        this.clear();
        for (const item of items) {
            this.push(item);
        }
        return true;
    }

    /**
     * Copies the values into a plain array, front to back.
     *
     * @returns A new array of the deque's values.
     */
    toArray(): T[] {
        const out: T[] = [];
        for (let i = 0; i < this.#size; i++) {
            out.push(this.#buffer[(this.#head + i) & this.#mask] as T);
        }
        return out;
    }

    /**
     * Yields values front to back.
     */
    *[Symbol.iterator](): Iterator<T, undefined, undefined> {
        for (let i = 0; i < this.#size; i++) {
            yield this.#buffer[(this.#head + i) & this.#mask] as T;
        }
    }

    /**
     * Returns the JSON form, front to back.
     *
     * @returns A JSON array of the deque's values.
     */
    toJSON(): JSONArray {
        return this.toArray().map((v) => serialize(v)) as JSONArray;
    }

    /**
     * Renders the values front to back as a comma-separated string.
     *
     * @returns The serialized values.
     */
    toString(): string {
        return this.toJSON().join(',');
    }

    /**
     * Compares values position by position.
     *
     * @param value - The candidate to compare against.
     * @returns `true` when both deques hold equal values in the same order.
     */
    equals(value: unknown): boolean {
        if (!(value instanceof Deque)) return false;
        if (value.length !== this.#size) return false;
        for (let i = 0; i < this.#size; i++) {
            if (this.get(i) !== value.get(i)) return false;
        }
        return true;
    }
}
