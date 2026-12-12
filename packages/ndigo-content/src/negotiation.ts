/**
 * Content negotiation from `Accept-Language` headers.
 */
import { compareBy, invertComparison, numberComparator } from '@ndigo/core';

import { ContentSource } from './content';
import { LanguageCode } from './language-code';
import * as LanguageCodes from './language-codes';

/**
 * Parses the preferred language tag from an `Accept-Language` header value.
 *
 * Tags are ranked by their `q` weight (default `1`); `q=0` entries (explicitly
 * unacceptable) and the `*` wildcard are ignored. Ties keep the header order.
 *
 * @param header - The raw `Accept-Language` header value.
 * @returns The preferred language tag, or `undefined`.
 *
 * @example
 * ```ts
 * parseAcceptLanguage('fr-CH, fr;q=0.9, en;q=0.8'); // 'fr-CH'
 * parseAcceptLanguage('en;q=0.5, fr;q=0.9');        // 'fr'
 * parseAcceptLanguage('de;q=0, en;q=0.8');          // 'en'
 * parseAcceptLanguage('*');                          // undefined
 * ```
 */
export const parseAcceptLanguage = (header: string): string | undefined => {
    const candidates: { tag: string; q: number }[] = [];

    for (const part of header.split(',')) {
        const [rawTag, ...params] = part.split(';');
        const tag = rawTag?.trim();

        if (!tag || tag === '*') {
            continue;
        }

        const qParam = params.find((param) => param.trim().startsWith('q='));
        const q = qParam ? Number.parseFloat(qParam.trim().slice(2)) : 1;

        if (Number.isNaN(q) || q <= 0) {
            continue;
        }

        candidates.push({ tag, q });
    }

    if (!candidates.length) {
        return undefined;
    }

    // Stable sort: equal weights retain header order.
    candidates.sort(invertComparison(compareBy((candidate) => candidate.q, numberComparator.compare)));

    return candidates[0]?.tag;
};

/**
 * Content source that resolves content using Accept-Language negotiation.
 *
 * Parses the `Accept-Language` header from a request to determine the preferred
 * language, then resolves content from a delegate source. This bridges
 * `@ndigo/content` content sources with HTTP request-level language negotiation.
 *
 * @example
 * ```ts
 * import { NegotiatingContentSource, StaticContentSource } from '@ndigo/content';
 *
 * const source = new StaticContentSource({ title: { en: 'Hello', fr: 'Bonjour' } });
 * const negotiator = new NegotiatingContentSource(source, 'en');
 *
 * console.log(await negotiator.getContent('title', 'fr-CH, fr;q=0.9')); // 'Bonjour'
 * console.log(await negotiator.getContent('title', 'de')); // 'Hello'
 * ```
 */
export class NegotiatingContentSource implements ContentSource {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "NegotiatingContentSource".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object NegotiatingContentSource]"
     */
    get [Symbol.toStringTag](): string {
        return 'NegotiatingContentSource';
    }

    #source: ContentSource;
    #defaultLanguage: string;

    /**
     * Creates a negotiating content source.
     *
     * @param source - The underlying content source providing translations.
     * @param defaultLanguage - Fallback language when the header cannot be parsed.
     */
    constructor(source: ContentSource, defaultLanguage: string | LanguageCode = LanguageCodes.EN) {
        this.#source = source;
        this.#defaultLanguage = String(defaultLanguage);
    }

    /**
     * Resolves content using the language from the Accept-Language header.
     *
     * The `language` parameter is treated as a raw `Accept-Language` header value.
     * The first language tag is parsed and used for content resolution.
     * Region subtags (e.g. `fr-CH`) are stripped to the base language (`fr`)
     * before looking up content.
     *
     * @param key - The content key to resolve.
     * @param language - An `Accept-Language` header value or bare language code.
     * @returns The translated content, or the key when no translation is found.
     */
    async getContent(key: string, language: string | LanguageCode): Promise<string> {
        const lang = String(language);
        // A q parameter can appear on a single tag (`fr;q=0.9`), so parse
        // whenever the value is a real header fragment, not just when it has
        // multiple comma-separated entries.
        const isHeader = lang.includes(',') || lang.includes(';');
        const resolved = isHeader ? (parseAcceptLanguage(lang) ?? this.#defaultLanguage) : lang;

        // Strip region subtag (e.g. fr-CH → fr) for content lookup
        const baseLang = resolved.split('-')[0];
        if (baseLang !== resolved) {
            const result = await this.#source.getContent(key, baseLang);
            if (result !== key) {
                return result;
            }
        }

        const result = await this.#source.getContent(key, resolved);
        if (result !== key) {
            return result;
        }

        // Try the default language as a final fallback
        if (resolved !== this.#defaultLanguage) {
            return this.#source.getContent(key, this.#defaultLanguage);
        }

        return key;
    }

    /**
     * The default language configured for this source.
     */
    get defaultLanguage(): string {
        return this.#defaultLanguage;
    }
}
