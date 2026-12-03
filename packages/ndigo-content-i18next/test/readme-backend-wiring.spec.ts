/**
 * README backend wiring: the documented `i18next-http-backend` +
 * `I18nextMessageSource` composition (the lazy-loading fence) stays type-valid
 * across dependency bumps — a backend-package API rename breaks this spec
 * before it breaks a copy-pasted example.
 */
import HttpBackend from 'i18next-http-backend';
import { describe, expect, it } from 'vitest';
import { I18nextMessageSource } from '../src/i18next-message-source';

describe('README backend wiring', () => {
    it('accepts an HttpBackend through the message-source options', () => {
        const source = new I18nextMessageSource({
            backend: new HttpBackend({ loadPath: '/locales/{{lng}}/{{ns}}.json' }),
            fallbackLanguage: 'en',
        });
        expect(source).toBeDefined();
    });
});
