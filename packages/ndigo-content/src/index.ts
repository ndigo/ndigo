/**
 * Public API of `@ndigo/content` — messages, language codes, themes, and
 * negotiation.
 *
 * @example
 * ```ts
 * import { LanguageCode, StaticContentSource, TTLContentSource } from '@ndigo/content';
 *
 * const staticSource = new StaticContentSource({ title: { en: 'Hello', fr: 'Bonjour' } });
 * const cached = new TTLContentSource((key, language) => staticSource.getContent(key, language), 60_000);
 * const french = new LanguageCode('FR');
 *
 * console.log(await cached.getContent('title', french)); // 'Bonjour'
 * console.log(cached.size); // 1
 * ```
 */
import * as LanguageCodes from './language-codes';

export * from './content';
export * from './language-code';
export * from './language-codes';
export * from './message-source';
export * from './dictionary-message-source';
export * from './theme';
export * from './ttl';
export * from './composite';
export * from './negotiation';
export * from './priority';

export { LanguageCodes };
