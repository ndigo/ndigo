/**
 * TTL-cached content loading with explicit invalidation.
 */
import { ContentSource } from './content';
import { LanguageCode } from './language-code';

/**
 * An async loader function that resolves content for a given key and language.
 *
 * @example
 * ```ts
 * type _Alias = ContentLoader;
 * ```
 */
export type ContentLoader = (key: string, language: string | LanguageCode) => Promise<string>;

/**
 * Content source that wraps a loader with a TTL-based in-memory cache.
 *
 * `getContent` is async by contract; the loader runs once per key+language
 * pair and the result is cached until it expires.
 *
 * @example
 * ```ts
 * import { TTLContentSource } from '@ndigo/content';
 *
 * const source = new TTLContentSource(async (key, language) => `${key}:${language}`, 60_000);
 * console.log(await source.getContent('title', 'en')); // 'title:en'
 * console.log(source.size); // 1
 * source.invalidate();
 * console.log(source.size); // 0
 * ```
 */
export class TTLContentSource implements ContentSource {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "TTLContentSource".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object TTLContentSource]"
     */
    get [Symbol.toStringTag](): string {
        return 'TTLContentSource';
    }

    #loader: ContentLoader;
    #ttl: number;
    #cache: Map<string, { value: string; expiresAt: number }>;
    /** In-flight loads, so concurrent misses share one loader call. */
    #pending: Map<string, Promise<string>>;
    /** Last time expired entries were swept (see the expiry sweep below). */
    #lastSweep = 0;

    /**
     * Creates a TTL content source.
     *
     * @param loader - Async function that loads content by key and language.
     * @param ttl - Cache lifetime in milliseconds. Defaults to 60 000 ms.
     */
    constructor(loader: ContentLoader, ttl = 60_000) {
        this.#loader = loader;
        this.#ttl = ttl;
        this.#cache = new Map();
        this.#pending = new Map();
    }

    /**
     * The number of entries currently held (expired entries are swept at
     * most once per TTL window, so this reflects live-plus-not-yet-swept
     * entries).
     */
    get size(): number {
        return this.#cache.size;
    }

    /**
     * Loads content via the loader when no unexpired cached value exists,
     * stores it, and returns it.
     *
     * Expired entries are swept at most once per TTL window so dynamic keys
     * cannot retain memory indefinitely while writes stay O(1) amortized.
     *
     * @param key - The content key to resolve.
     * @param language - The requested language code.
     * @returns The resolved content value.
     */
    async getContent(key: string, language: string | LanguageCode): Promise<string> {
        const lang = String(language);
        const cacheKey = cacheKeyOf(key, lang);
        const entry = this.#cache.get(cacheKey);

        if (entry && Date.now() < entry.expiresAt) {
            return entry.value;
        }
        if (entry) {
            this.#cache.delete(cacheKey);
        }

        // Coalesce concurrent misses: without this every caller of a cold
        // key runs the loader (the cache stampede).
        const pending = this.#pending.get(cacheKey);
        if (pending !== undefined) {
            return pending;
        }

        const load = this.#loader(key, lang)
            .then((value) => {
                this.#sweepExpired(Date.now());
                this.#cache.set(cacheKey, {
                    value,
                    expiresAt: Date.now() + this.#ttl,
                });
                return value;
            })
            .finally(() => {
                this.#pending.delete(cacheKey);
            });

        this.#pending.set(cacheKey, load);
        return load;
    }

    /**
     * Evicts all cached entries, forcing the next load to call the loader.
     */
    invalidate(): void {
        this.#cache.clear();
    }

    /**
     * Removes every entry whose TTL has elapsed, at most once per TTL window.
     * A per-write sweep is O(n) on every write; amortizing it over the TTL
     * keeps memory bounded in time without turning writes quadratic.
     */
    #sweepExpired(now: number): void {
        if (now - this.#lastSweep < this.#ttl) {
            return;
        }
        this.#lastSweep = now;
        for (const [key, entry] of this.#cache) {
            if (now >= entry.expiresAt) {
                this.#cache.delete(key);
            }
        }
    }

    /**
     * Evicts the cache entry for a specific key+language pair.
     *
     * @param key - The content key.
     * @param language - The language whose entry is evicted.
     * @returns Nothing; the entry is removed when present.
     */
    invalidateEntry(key: string, language: string | LanguageCode): void {
        this.#cache.delete(cacheKeyOf(key, String(language)));
    }
}

/**
 * Composite cache key. NUL cannot appear in a language code and is
 * vanishingly unlikely in a content key, so `a:b` + `en` and `a` + `b:en`
 * no longer collide.
 *
 * @param key - The content key.
 * @param language - The resolved language string.
 * @returns The cache key.
 */
const cacheKeyOf = (key: string, language: string): string => `${key}\u0000${language}`;
