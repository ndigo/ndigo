/**
 * i18next integration for the Ndigo content pipeline.
 *
 * @example
 * ```ts
 * import { LanguageCode } from '@ndigo/content';
 * import { I18nextMessageSource } from '@ndigo/content-i18next';
 *
 * const messages = new I18nextMessageSource({
 *     resources: { fr: { translation: { greeting: 'Bonjour {{name}} !' } } },
 *     language: 'fr',
 * });
 * const french = new LanguageCode('fr');
 *
 * console.log(await messages.getMessage('greeting', { values: { name: 'Ada' } }, french)); // 'Bonjour Ada !'
 * console.log(messages.language); // 'fr'
 * ```
 */
export * from './i18next-message-source';
