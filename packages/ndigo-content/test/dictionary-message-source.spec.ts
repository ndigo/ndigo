/**
 * Dictionary-backed message source: interpolation and language fallback.
 */
import { describe, test, expect } from 'vitest';
import { DictionaryMessageSource } from '../src/dictionary-message-source';
import { LanguageCode } from '../src/language-code';

describe('@ndigo/content DictionaryMessageSource', () => {
    const messages = new DictionaryMessageSource(
        {
            greeting: { en: 'Hello {{name}}!', fr: 'Bonjour {{name}} !' },
            items: { en: '{{count}} items' },
        },
        'en'
    );

    test('resolves the exact language', async () => {
        expect(await messages.getMessage('greeting', { values: { name: 'Ada' } }, 'fr')).toBe('Bonjour Ada !');
    });

    test('falls back to the base language for a regional tag', async () => {
        expect(await messages.getMessage('greeting', { values: { name: 'Ada' } }, 'fr-CA')).toBe('Bonjour Ada !');
    });

    test('falls back to the default language and then the key', async () => {
        expect(await messages.getMessage('greeting', { values: { name: 'Ada' } }, 'de')).toBe('Hello Ada!');
        expect(await messages.getMessage('missing')).toBe('missing');
    });

    test('uses the default language when no language is given', async () => {
        expect(await messages.getMessage('greeting', { values: { name: 'Ada' } })).toBe('Hello Ada!');
        expect(messages.defaultLanguage).toBe('en');
    });

    test('accepts a LanguageCode as the default language', async () => {
        const source = new DictionaryMessageSource({ title: { en: 'Title' } }, new LanguageCode('EN'));
        expect(source.defaultLanguage).toBe('en');
        expect(await source.getMessage('title', {}, 'fr')).toBe('Title');
    });

    test('interpolates values anywhere in the message and leaves unknown placeholders intact', async () => {
        const source = new DictionaryMessageSource({ pair: { en: '{{a}} and {{a}}, not {{b}}' } });
        expect(await source.getMessage('pair', { values: { a: 'x' } }, 'en')).toBe('x and x, not {{b}}');
    });

    test('interpolates the plural count as {{count}}', async () => {
        expect(await messages.getMessage('items', { count: 3 }, 'en')).toBe('3 items');
        expect(await messages.getMessage('items', {}, 'en')).toBe('{{count}} items');
    });

    test('never resolves inherited object members as messages', async () => {
        const source = new DictionaryMessageSource({}, 'en');
        expect(await source.getMessage('constructor', {}, 'en')).toBe('constructor');
        expect(await source.getMessage('toString', {}, 'en')).toBe('toString');
    });

    test('renders its tag', () => {
        expect(Object.prototype.toString.call(messages)).toBe('[object DictionaryMessageSource]');
    });
});
