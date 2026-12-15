import { describe, it, expect } from 'vitest';
import { Trie } from '../src/trie';

describe('Trie', () => {
    it('insert/search', () => {
        const t = new Trie<number>();
        t.insert('foo', 1).insert('bar', 2);
        expect(t.search('foo')).toBe(1);
        expect(t.search('baz')).toBeUndefined();
        expect(t.has('bar')).toBe(true);
    });

    it('startsWith and wordsWithPrefix', () => {
        const t = new Trie<number>();
        t.insert('cat', 1).insert('car', 2).insert('dog', 3);
        expect(t.startsWith('ca')).toBe(true);
        expect([...t.wordsWithPrefix('ca')].map(([w]) => w).sort()).toEqual(['car', 'cat']);
    });

    it('delete', () => {
        const t = new Trie<number>();
        t.insert('foo', 1);
        expect(t.delete('foo')).toBe(true);
        expect(t.has('foo')).toBe(false);
        expect(t.size).toBe(0);
    });

    it('delete reports true when the word is a prefix of another', () => {
        const t = new Trie<number>();
        t.insert('foo', 1).insert('foobar', 2);

        expect(t.delete('foo')).toBe(true);
        expect(t.has('foo')).toBe(false);
        expect(t.has('foobar')).toBe(true);
        expect(t.size).toBe(1);
        expect(t.delete('foo')).toBe(false);
    });

    it('delete handles astral characters like insert and search', () => {
        const t = new Trie<number>();
        t.insert('😀', 1).insert('😀x', 2);

        expect(t.has('😀')).toBe(true);
        expect(t.delete('😀')).toBe(true);
        expect(t.has('😀')).toBe(false);
        expect(t.has('😀x')).toBe(true);
        expect(t.delete('😀x')).toBe(true);
        expect(t.size).toBe(0);
    });
});
