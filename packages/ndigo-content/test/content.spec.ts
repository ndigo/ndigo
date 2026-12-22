/**
 */
import { describe, test, expect } from 'vitest';
import { AsContentSourceAware, StaticContentSource, likeContentSource, likeContentSourceAware } from '../src/content';

describe('@ndigo/content content utilities', () => {
    test('StaticContentSource resolves language with fallback', async () => {
        const source = new StaticContentSource(
            {
                welcome: {
                    en: 'Welcome',
                    es: 'Bienvenido',
                },
            },
            'en'
        );

        expect(await source.getContent('welcome', 'es')).toBe('Bienvenido');
        expect(await source.getContent('welcome', 'fr')).toBe('Welcome');
        expect(await source.getContent('missing', 'en')).toBe('missing');
        // Inherited object members are not content.
        expect(await source.getContent('constructor', 'name')).toBe('constructor');
        expect(source.hasContent('toString', 'en')).toBe(false);
    });

    test('region subtags resolve to their base language, exact tags first', async () => {
        const source = new StaticContentSource(
            {
                welcome: { en: 'Welcome', fr: 'Bienvenue', 'fr-CA': 'Bienvenue au Canada' },
            },
            'en'
        );

        expect(await source.getContent('welcome', 'fr-CA')).toBe('Bienvenue au Canada');
        expect(await source.getContent('welcome', 'fr-BE')).toBe('Bienvenue');
        expect(source.hasContent('welcome', 'fr-BE')).toBe(true);
        expect(source.hasContent('welcome', 'de-DE')).toBe(true); // default language
    });

    test('AsContentSourceAware injects content source on instances', async () => {
        class Plain {}

        class AwareExample extends AsContentSourceAware(Plain) {}

        const source = new StaticContentSource({
            hello: { en: 'Hello' },
        });

        const instance = new AwareExample();
        instance.setContentSource(source);

        // contentSource is attached reflectively and not part of the public type:
        // narrow from unknown, then validate the runtime shape with the package guard.
        const candidate: unknown = instance;
        if (typeof candidate !== 'object' || candidate === null || !('contentSource' in candidate)) {
            throw new Error('expected content source to be attached');
        }
        const attached = candidate.contentSource;
        if (!likeContentSource(attached)) {
            throw new Error('expected content source to be attached');
        }

        expect(attached).toBe(source);
        expect(await attached.getContent('hello', 'en')).toBe('Hello');
    });

    test('duck typing guards for content source and aware objects', () => {
        const source = new StaticContentSource({
            hello: { en: 'Hello' },
        });

        const awareCandidate = {
            isAware: true,
            setContentSource: () => {},
        };

        expect(likeContentSource(source)).toBe(true);
        expect(likeContentSourceAware(awareCandidate)).toBe(true);
    });
});
