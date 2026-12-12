/**
 */
import { describe, test, expect, vi } from 'vitest';
import { TTLContentSource, type ContentLoader } from '../src/ttl';

describe('TTLContentSource', () => {
    test('loads and caches content', async () => {
        const loader = vi.fn().mockResolvedValue('Hello');
        const source = new TTLContentSource(loader);

        const result = await source.getContent('welcome', 'en');
        expect(result).toBe('Hello');
        expect(loader).toHaveBeenCalledTimes(1);

        // Second call uses the cache.
        const cached = await source.getContent('welcome', 'en');
        expect(cached).toBe('Hello');
        expect(loader).toHaveBeenCalledTimes(1);
    });

    test('caches per key+language pair', async () => {
        const loader = vi.fn().mockResolvedValue('Bonjour');
        const source = new TTLContentSource(loader);

        expect(await source.getContent('welcome', 'fr')).toBe('Bonjour');
        expect(await source.getContent('welcome', 'en')).toBe('Bonjour');
        expect(loader).toHaveBeenCalledTimes(2);
    });

    test('coalesces concurrent misses into one loader call', async () => {
        const loader = vi.fn().mockResolvedValue('Hello');
        const source = new TTLContentSource(loader);

        const [first, second, third] = await Promise.all([
            source.getContent('welcome', 'en'),
            source.getContent('welcome', 'en'),
            source.getContent('welcome', 'en'),
        ]);

        expect([first, second, third]).toEqual(['Hello', 'Hello', 'Hello']);
        expect(loader).toHaveBeenCalledTimes(1);
    });

    test('a retried load runs again after a rejection', async () => {
        const loader = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce('Hello');
        const source = new TTLContentSource(loader);

        await expect(source.getContent('welcome', 'en')).rejects.toThrow('boom');
        expect(await source.getContent('welcome', 'en')).toBe('Hello');
        expect(loader).toHaveBeenCalledTimes(2);
    });

    test('keys containing a colon do not collide with the language separator', async () => {
        const loader: ContentLoader = vi.fn(async (key, language) => `${key}|${language}`);
        const source = new TTLContentSource(loader);

        expect(await source.getContent('a:b', 'en')).toBe('a:b|en');
        expect(await source.getContent('a', 'b:en')).toBe('a|b:en');
        expect(loader).toHaveBeenCalledTimes(2);
    });

    test('invalidate clears all cache entries', async () => {
        const loader = vi.fn().mockResolvedValue('Hello');
        const source = new TTLContentSource(loader);

        await source.getContent('welcome', 'en');
        source.invalidate();

        expect(await source.getContent('welcome', 'en')).toBe('Hello');
        expect(loader).toHaveBeenCalledTimes(2);
    });

    test('invalidateEntry removes a single cache entry', async () => {
        const loader = vi.fn().mockResolvedValue('Hello');
        const source = new TTLContentSource(loader);

        await source.getContent('welcome', 'en');
        await source.getContent('goodbye', 'en');

        source.invalidateEntry('welcome', 'en');

        expect(loader).toHaveBeenCalledTimes(2);
        expect(await source.getContent('welcome', 'en')).toBe('Hello');
        expect(await source.getContent('goodbye', 'en')).toBe('Hello');
        expect(loader).toHaveBeenCalledTimes(3);
    });

    test('sweeps expired entries on write so dynamic keys do not accumulate (PWB-REV-017)', async () => {
        vi.useFakeTimers();
        try {
            const loader = vi.fn().mockResolvedValue('Hello');
            const source = new TTLContentSource(loader, 1000);

            await source.getContent('a', 'en');
            await source.getContent('b', 'en');
            await source.getContent('c', 'en');
            expect(source.size).toBe(3);

            vi.advanceTimersByTime(1001);

            // The write sweeps the three expired entries before inserting.
            await source.getContent('d', 'en');
            expect(source.size).toBe(1);
        } finally {
            vi.useRealTimers();
        }
    });

    test('reloads after TTL expires', async () => {
        vi.useFakeTimers();
        const loader = vi.fn().mockResolvedValue('Hello');
        const source = new TTLContentSource(loader, 1000);

        await source.getContent('welcome', 'en');
        expect(loader).toHaveBeenCalledTimes(1);

        vi.advanceTimersByTime(1001);

        // Cache is now stale — the loader runs again.
        expect(await source.getContent('welcome', 'en')).toBe('Hello');
        expect(loader).toHaveBeenCalledTimes(2);

        vi.useRealTimers();
    });
});
