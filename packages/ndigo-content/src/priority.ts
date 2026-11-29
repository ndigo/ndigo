/**
 * Priority-ordered content source selection.
 */
import { ContentSource } from './content';
import { LanguageCode } from './language-code';

/**
 * Content source that merges multiple sources in priority order.
 *
 * Higher-priority sources override values from lower-priority sources.
 * This enables theme composition — a base theme provides defaults and
 * an overriding theme only needs to supply the values it changes.
 *
 * @example
 * ```ts
 * import { PriorityContentSource, StaticContentSource } from '@ndigo/content';
 *
 * const base = new StaticContentSource({ title: { en: 'My App' }, tagline: { en: 'Welcome' } });
 * const override = new StaticContentSource({ tagline: { en: 'Hello!' } });
 *
 * const source = new PriorityContentSource([override, base]);
 * console.log(await source.getContent('title', 'en')); // 'My App'
 * console.log(await source.getContent('tagline', 'en')); // 'Hello!'
 * ```
 */
export class PriorityContentSource implements ContentSource {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "PriorityContentSource".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object PriorityContentSource]"
     */
    get [Symbol.toStringTag](): string {
        return 'PriorityContentSource';
    }

    #sources: ContentSource[];

    /**
     * Creates a priority-ordered content source.
     *
     * @param sources - Sources ordered by priority, highest first.
     *                  The first source with a non-trivial translation wins.
     * @throws When no sources are provided.
     */
    constructor(sources: ContentSource[]) {
        if (!sources.length) {
            throw new TypeError('PriorityContentSource requires at least one source');
        }
        this.#sources = sources;
    }

    /**
     * Resolves content by trying each source in priority order.
     *
     * Returns the first value that differs from the requested key,
     * meaning a real translation was found. Falls back to the key
     * itself when no source has a translation.
     *
     * @param key - The content key.
     * @param language - The requested language code.
     * @returns The translated value from the highest-priority source, or the key.
     */
    async getContent(key: string, language: string | LanguageCode): Promise<string> {
        for (const source of this.#sources) {
            // oxlint-disable-next-line no-await-in-loop -- sources resolve in priority order with first-match-wins; parallelizing would change which translation wins.
            const result = await source.getContent(key, language);
            if (result !== key) {
                return result;
            }
        }
        return key;
    }
}
