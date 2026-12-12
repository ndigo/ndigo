/**
 * Configuration options for the IndexedDB resource loader.
 *
 * @example
 * ```ts
 * const value = {} as IndexedDBConfig;
 * ```
 */
export interface IndexedDBConfig {
    /** Database name. Defaults to `'ndigo-store'`. */
    dbName?: string;
    /** Object store name. Defaults to `'store'`. */
    storeName?: string;
    /** Database version. Defaults to `1`. */
    version?: number;
}

/**
 * Resource loader that persists data to IndexedDB.
 *
 * Provides async key-value storage backed by the browser's IndexedDB API.
 * Suitable for larger datasets than `localStorage` can handle.
 *
 * @example
 * ```ts
 * import { IndexedDBResourceLoader } from '@ndigo/platform-web';
 *
 * const store = new IndexedDBResourceLoader({ dbName: 'my-app' });
 * await store.setItem('settings', { theme: 'dark' });
 *
 * console.log(JSON.stringify(await store.getItem('settings'))); // '{"theme":"dark"}'
 * ```
 */
export class IndexedDBResourceLoader {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "IndexedDBResourceLoader".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object IndexedDBResourceLoader]"
     */
    get [Symbol.toStringTag](): string {
        return 'IndexedDBResourceLoader';
    }

    readonly #dbName: string;
    readonly #storeName: string;
    readonly #version: number;
    #dbPromise: Promise<IDBDatabase> | null;

    constructor(config: IndexedDBConfig = {}) {
        this.#dbName = config.dbName ?? 'ndigo-store';
        this.#storeName = config.storeName ?? 'store';
        this.#version = config.version ?? 1;
        this.#dbPromise = null;
    }

    /**
     * Opens or creates the IndexedDB database.
     *
     * A failed open clears the memoized promise so a later call retries —
     * one transient failure must not brick the loader for its lifetime
     * A `versionchange` (another tab upgrading) closes this
     * connection and clears the memo so the next call reopens; a `blocked`
     * open is surfaced as an error instead of hanging.
     */
    #openDB(): Promise<IDBDatabase> {
        if (this.#dbPromise) {
            return this.#dbPromise;
        }

        const openPromise = new Promise<IDBDatabase>((resolve, reject) => {
            const request = indexedDB.open(this.#dbName, this.#version);
            // A blocked open rejects, but the browser may still complete it
            // later; the connection is then closed instead of left open with
            // no owner (which would keep blocking other tabs' upgrades).
            let settled = false;

            request.onupgradeneeded = () => {
                const db = request.result;
                if (!db.objectStoreNames.contains(this.#storeName)) {
                    db.createObjectStore(this.#storeName, { keyPath: 'id' });
                }
            };

            request.onsuccess = () => {
                const db = request.result;
                if (settled) {
                    db.close();
                    return;
                }
                settled = true;

                // Another context wants to upgrade: release our connection so
                // it is not blocked, and forget it so the next operation
                // reopens at the new version.
                db.onversionchange = () => {
                    db.close();
                    this.#dbPromise = null;
                };

                resolve(db);
            };
            request.onerror = () => {
                settled = true;
                reject(request.error);
            };
            request.onblocked = () => {
                settled = true;
                reject(new Error(`IndexedDB open for "${this.#dbName}" is blocked by another connection`));
            };
        });

        this.#dbPromise = openPromise.catch((error: unknown) => {
            this.#dbPromise = null;
            throw error;
        });

        return this.#dbPromise;
    }

    /**
     * Closes the open connection and clears the memoized open promise.
     * Idempotent — a subsequent operation reopens the database.
     */
    close(): void {
        const pending = this.#dbPromise;
        this.#dbPromise = null;
        void pending?.then((db) => db.close()).catch(() => undefined);
    }

    /**
     * Stores a value in IndexedDB.
     *
     * @param key - The storage key.
     * @param value - The value to store.
     * @returns A promise that resolves once written.
     */
    async setItem(key: string, value: unknown): Promise<void> {
        const db = await this.#openDB();
        return new Promise<void>((resolve, reject) => {
            const tx = db.transaction(this.#storeName, 'readwrite');
            const store = tx.objectStore(this.#storeName);
            store.put({ id: key, value, updatedAt: Date.now() });
            settleTransaction(tx, resolve, reject);
        });
    }

    /**
     * Retrieves a value from IndexedDB.
     *
     * @param key - The storage key.
     * @returns The stored value, or `null` when not found.
     */
    async getItem<T = unknown>(key: string): Promise<T | null> {
        const db = await this.#openDB();
        return new Promise<T | null>((resolve, reject) => {
            const tx = db.transaction(this.#storeName, 'readonly');
            const store = tx.objectStore(this.#storeName);
            const request = store.get(key);

            request.onsuccess = () => {
                const result = request.result;
                resolve(result ? (result.value as T) : null);
            };
            request.onerror = () => reject(request.error);
            tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
        });
    }

    /**
     * Removes a value from IndexedDB.
     *
     * @param key - The storage key to remove.
     * @returns A promise that resolves once removed.
     */
    async removeItem(key: string): Promise<void> {
        const db = await this.#openDB();
        return new Promise<void>((resolve, reject) => {
            const tx = db.transaction(this.#storeName, 'readwrite');
            const store = tx.objectStore(this.#storeName);
            store.delete(key);
            settleTransaction(tx, resolve, reject);
        });
    }

    /**
     * Clears all values from the store.
     *
     * @returns A promise that resolves once cleared.
     */
    async clear(): Promise<void> {
        const db = await this.#openDB();
        return new Promise<void>((resolve, reject) => {
            const tx = db.transaction(this.#storeName, 'readwrite');
            const store = tx.objectStore(this.#storeName);
            store.clear();
            settleTransaction(tx, resolve, reject);
        });
    }

    /**
     * Returns all keys in the store.
     *
     * @returns The stored keys.
     */
    async keys(): Promise<string[]> {
        const db = await this.#openDB();
        return new Promise<string[]>((resolve, reject) => {
            const tx = db.transaction(this.#storeName, 'readonly');
            const store = tx.objectStore(this.#storeName);
            const request = store.getAllKeys();

            request.onsuccess = () => resolve(request.result as string[]);
            request.onerror = () => reject(request.error);
            tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
        });
    }
}

/**
 * Settles a transaction promise on completion, error, or abort.
 *
 * `onerror` alone is not enough: a transaction can abort without an error
 * event (quota exceeded, or the connection closed by a `versionchange`),
 * which used to leave the promise pending forever.
 *
 * @param tx - The transaction to observe.
 * @param resolve - Resolves the wrapping promise.
 * @param reject - Rejects the wrapping promise.
 */
function settleTransaction(tx: IDBTransaction, resolve: () => void, reject: (reason?: unknown) => void): void {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
}
