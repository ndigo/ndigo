/**
 * A prefix tree (trie) for string keys with O(m) insert/search/prefix operations.
 */
import { Serializable, JSONArray, serialize, Equatable } from '@ndigo/core';

interface TrieNode<V> {
    children: Map<string, TrieNode<V>>;
    value: V | undefined;
    terminal: boolean;
}

/**
 * A prefix tree (trie) for string keys with O(m) insert/search/prefix
 * operations, where m is the key length.
 *
 * @example
 * ```ts
 * import { Trie } from '@ndigo/collections';
 *
 * const trie = new Trie<number>();
 * trie.insert('cat', 1);
 * trie.insert('car', 2);
 *
 * console.log(trie.search('cat')); // 1
 * console.log(trie.startsWith('ca')); // true
 * console.log([...trie.wordsWithPrefix('ca')]); // [ [ 'car', 2 ], [ 'cat', 1 ] ]
 * ```
 */
export class Trie<V = unknown> implements Serializable, Equatable<Trie<V>> {
    #root: TrieNode<V> = { children: new Map(), value: undefined, terminal: false };
    #size: number = 0;

    get [Symbol.toStringTag](): string {
        return 'Trie';
    }

    /**
     * Number of stored words.
     */
    get size(): number {
        return this.#size;
    }

    /**
     * Adds a word or replaces its value.
     *
     * @param word - The key to store.
     * @param value - The value to associate with the key.
     * @returns This trie, for chaining.
     */
    insert(word: string, value: V): this {
        let node = this.#root;
        for (const ch of word) {
            let child = node.children.get(ch);
            if (child === undefined) {
                child = { children: new Map(), value: undefined, terminal: false };
                node.children.set(ch, child);
            }
            node = child;
        }
        if (!node.terminal) {
            this.#size++;
        }
        node.terminal = true;
        node.value = value;
        return this;
    }

    /**
     * Looks up a complete word.
     *
     * @param word - The exact key to find.
     * @returns The stored value, or `undefined` when the word is absent.
     */
    search(word: string): V | undefined {
        const node = this.#findNode(word);
        return node !== null && node.terminal ? node.value : undefined;
    }

    /**
     * Tests for a complete word.
     *
     * @param word - The exact key to test.
     * @returns `true` when the word was inserted.
     */
    has(word: string): boolean {
        const node = this.#findNode(word);
        return node !== null && node.terminal;
    }

    #findNode(prefix: string): TrieNode<V> | null {
        let node: TrieNode<V> | null = this.#root;
        for (const ch of prefix) {
            if (node === null) return null;
            const child = node.children.get(ch);
            node = child === undefined ? null : child;
        }
        return node;
    }

    /**
     * Tests whether any word begins with the prefix.
     *
     * @param prefix - The prefix to test.
     * @returns `true` when a stored word starts with `prefix`.
     */
    startsWith(prefix: string): boolean {
        return this.#findNode(prefix) !== null;
    }

    /**
     * Removes a word and prunes now-empty branches.
     *
     * @param word - The exact key to remove.
     * @returns `true` when the word was present.
     */
    delete(word: string): boolean {
        // Iterate code points, exactly like insert/search: indexing UTF-16
        // code units would look up a lone surrogate for astral characters and
        // never find the node insert created.
        const chars = Array.from(word);
        let deleted = false;
        // Returns whether `node` became an empty non-terminal leaf and can be
        // pruned from its parent; `deleted` records whether the word itself
        // was removed (a word that is a prefix of another is deleted without
        // pruning its children, and must still report true).
        const remove = (node: TrieNode<V>, depth: number): boolean => {
            if (depth === chars.length) {
                if (!node.terminal) return false;
                node.terminal = false;
                node.value = undefined;
                this.#size--;
                deleted = true;
                return node.children.size === 0;
            }
            const ch = chars[depth];
            const child = node.children.get(ch);
            if (child === undefined) return false;
            if (remove(child, depth + 1)) {
                node.children.delete(ch);
            }
            return !node.terminal && node.children.size === 0;
        };
        remove(this.#root, 0);
        return deleted;
    }

    /**
     * Yields every word starting with the prefix, depth first.
     *
     * @param prefix - The prefix to expand; `''` yields every word.
     * @returns A generator of `[word, value]` pairs.
     */
    *wordsWithPrefix(prefix: string): Generator<[string, V]> {
        const node = this.#findNode(prefix);
        if (node === null) return;
        const stack: Array<[TrieNode<V>, string]> = [[node, prefix]];
        while (stack.length > 0) {
            const [current, currentWord] = stack.pop() as [TrieNode<V>, string];
            if (current.terminal) {
                yield [currentWord, current.value as V];
            }
            for (const [ch, child] of current.children) {
                stack.push([child, currentWord + ch]);
            }
        }
    }

    /**
     * Removes every word.
     */
    clear(): void {
        this.#root = { children: new Map(), value: undefined, terminal: false };
        this.#size = 0;
    }

    /**
     * Returns the entries as `[word, value]` pairs.
     *
     * @returns A JSON array of word/value pairs.
     */
    toJSON(): JSONArray {
        const entries: Array<[string, V]> = [];
        for (const [word, value] of this.wordsWithPrefix('')) {
            entries.push([word, value]);
        }
        // serialize as array of [word, value]
        return entries.map(([w, v]) => [w, serialize(v)] as unknown as JSONArray[number]) as JSONArray;
    }

    /**
     * Summarizes the trie.
     *
     * @returns The stored word count.
     */
    toString(): string {
        return `${this.#size} entries`;
    }

    /**
     * Compares every stored word and value.
     *
     * @param value - The candidate to compare against.
     * @returns `true` when both tries hold the same words and values.
     */
    equals(value: unknown): boolean {
        if (!(value instanceof Trie)) return false;
        if (value.size !== this.#size) return false;
        for (const [word, v] of this.wordsWithPrefix('')) {
            if (value.search(word) !== v) return false;
        }
        return true;
    }
}
