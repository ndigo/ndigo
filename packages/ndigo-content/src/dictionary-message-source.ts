/**
 * In-memory message source with interpolation and language fallback.
 */
import { LanguageCode } from './language-code';
import * as LanguageCodes from './language-codes';
import { MessageParams, MessageSource } from './message-source';

/**
 * Nested dictionary of messages keyed by message id and language code.
 *
 * @example
 * ```ts
 * const messages: MessageDictionary = {
 *     greeting: { en: 'Hello {{name}}!', fr: 'Bonjour {{name}} !' },
 * };
 * ```
 */
export type MessageDictionary = Record<string, Record<string, string>>;

/**
 * Canonical placeholder syntax shared by every message source: `{{name}}`.
 */
const placeholderPattern = /\{\{\s*([^{}]+?)\s*\}\}/gu;

/**
 * Replaces `{{name}}` placeholders with the matching parameter value.
 *
 * Unknown placeholders are left untouched, matching i18next's default
 * behavior, so a missing value stays visible instead of rendering `undefined`.
 *
 * @param template - The message template.
 * @param params - Interpolation values and optional plural count.
 * @returns The interpolated message.
 */
const interpolate = (template: string, params?: MessageParams): string => {
    const values: Record<string, unknown> = { ...params?.values };
    if (params?.count !== undefined) {
        values['count'] = params.count;
    }

    return template.replace(placeholderPattern, (placeholder: string, name: string) => {
        const value = values[name];
        return value === undefined ? placeholder : String(value);
    });
};

/**
 * Own-property string lookup, so inherited members (`toString`, `constructor`)
 * never resolve as catalog entries.
 *
 * @param entry - The language catalog for one message key.
 * @param language - The language tag to look up.
 * @returns The catalog value, or `undefined`.
 */
const lookup = (entry: Record<string, string>, language: string): string | undefined =>
    Object.hasOwn(entry, language) && typeof entry[language] === 'string' ? entry[language] : undefined;

/**
 * In-memory {@link MessageSource} with `{{name}}` interpolation and language
 * fallback.
 *
 * Lookup order: the requested language, its base language (`fr-CA` → `fr`),
 * then the default language. Missing messages fall back to the key itself.
 * No external dependency, so it works offline and in tests.
 *
 * @example
 * ```ts
 * import { DictionaryMessageSource } from '@ndigo/content';
 *
 * const messages = new DictionaryMessageSource(
 *     { greeting: { en: 'Hello {{name}}!', fr: 'Bonjour {{name}} !' } },
 *     'en'
 * );
 * console.log(await messages.getMessage('greeting', { values: { name: 'Ada' } }, 'fr-CA')); // 'Bonjour Ada !'
 * console.log(await messages.getMessage('greeting', { values: { name: 'Ada' } }, 'de')); // 'Hello Ada!'
 * ```
 */
export class DictionaryMessageSource implements MessageSource {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "DictionaryMessageSource".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object DictionaryMessageSource]"
     */
    get [Symbol.toStringTag](): string {
        return 'DictionaryMessageSource';
    }

    #messages: MessageDictionary;
    #defaultLanguage: string;

    /**
     * Creates a dictionary-backed message source.
     *
     * @param messages - Messages keyed by message id and language.
     * @param defaultLanguage - Fallback language used when a translation is missing.
     */
    constructor(messages: MessageDictionary = {}, defaultLanguage: string | LanguageCode = LanguageCodes.EN) {
        this.#messages = messages;
        this.#defaultLanguage = String(defaultLanguage);
    }

    /**
     * The fallback language configured for this source.
     */
    get defaultLanguage(): string {
        return this.#defaultLanguage;
    }

    /**
     * Resolves and formats a message with `{{name}}` interpolation.
     *
     * @param key - The message key to resolve.
     * @param params - Interpolation values, plural count, and context.
     * @param language - Language override; the default language when omitted.
     * @returns The formatted message, or the key itself when missing.
     */
    async getMessage(key: string, params?: MessageParams, language?: string | LanguageCode): Promise<string> {
        const lang = language === undefined ? this.#defaultLanguage : String(language);
        // Own keys only: `messages['constructor']` would otherwise resolve to
        // an inherited member and serve it as a message.
        const entry = (Object.hasOwn(this.#messages, key) ? this.#messages[key] : undefined) ?? {};

        const baseLanguage = lang.split('-')[0];
        const template =
            lookup(entry, lang) ??
            (baseLanguage !== lang ? lookup(entry, baseLanguage) : undefined) ??
            lookup(entry, this.#defaultLanguage);

        return template === undefined ? key : interpolate(template, params);
    }
}
