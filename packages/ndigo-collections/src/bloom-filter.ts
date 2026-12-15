/**
 * Probabilistic set-membership filtering backed by Bloom-filter bitmaps.
 */
import { Serializable, Equatable } from '@ndigo/core';

/**
 * The JSON form of a {@link BloomFilter}: the bit width, hash count, packed
 * buckets, and insertion count.
 *
 * @example
 * ```ts
 * const json: BloomFilterJSON = { bits: 1024, hashes: 3, buckets: [], count: 1 };
 * ```
 */
export type BloomFilterJSON = {
    /** Number of bits in the filter. */
    bits: number;
    /** Number of hash functions per value. */
    hashes: number;
    /** The packed bitset, one 32-bit word per entry. */
    buckets: number[];
    /** Number of values added. */
    count: number;
};

function fnv1a32(input: string): number {
    let hash = 0x811c9dc5;
    const length = input.length;
    for (let i = 0; i < length; i++) {
        hash ^= input.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return hash >>> 0;
}

function toKey(value: unknown): string {
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean' || value === null) return String(value);
    try {
        return JSON.stringify(value) ?? String(value);
    } catch {
        return String(value);
    }
}

/**
 * A probabilistic set membership filter: `has()` may return false positives
 * but never false negatives. Memory is O(bits) and independent of the
 * number of distinct values stored.
 *
 * @example
 * ```ts
 * import { BloomFilter } from '@ndigo/collections';
 *
 * const filter = new BloomFilter(2048, 4);
 * filter.add('apple');
 *
 * console.log(filter.has('apple')); // true
 * console.log(filter.has('pear')); // false
 * ```
 */
export class BloomFilter implements Serializable, Equatable<BloomFilter> {
    #bits: number;
    #hashes: number;
    #buckets: Uint32Array;
    #count: number = 0;

    get [Symbol.toStringTag](): string {
        return 'BloomFilter';
    }

    /**
     * Bit width of the filter (rounded up to a 32-bit boundary).
     */
    get bitSize(): number {
        return this.#bits;
    }

    /**
     * Number of hash functions applied per value.
     */
    get hashCount(): number {
        return this.#hashes;
    }

    /**
     * Number of values added.
     */
    get size(): number {
        return this.#count;
    }

    constructor(bits: number, hashes: number) {
        if (!Number.isFinite(bits) || bits <= 0) throw new RangeError('bits must be a positive finite number');
        if (!Number.isFinite(hashes) || hashes <= 0) throw new RangeError('hashes must be a positive finite number');
        const m = Math.ceil(bits / 32) * 32;
        if (m > 0x100000000) throw new RangeError('bits exceeds maximum');
        this.#bits = m;
        this.#hashes = Math.max(1, Math.min(2048, Math.floor(hashes)));
        this.#buckets = new Uint32Array(m / 32);
    }

    /**
     * Sizes a filter for an expected item count and false-positive rate.
     *
     * @param expectedItems - How many values the filter should hold.
     * @param falsePositiveRate - Target false-positive rate in `(0, 1)`.
     * @returns A filter sized by the standard Bloom bound.
     */
    static withTargetError(expectedItems: number, falsePositiveRate: number): BloomFilter {
        if (!Number.isFinite(expectedItems) || expectedItems <= 0)
            throw new RangeError('expectedItems must be positive');
        if (!Number.isFinite(falsePositiveRate) || falsePositiveRate <= 0 || falsePositiveRate >= 1)
            throw new RangeError('falsePositiveRate must be in (0,1)');
        const m = Math.ceil(-(expectedItems * Math.log(falsePositiveRate)) / Math.log(2) ** 2);
        const k = Math.max(1, Math.round((m / expectedItems) * Math.log(2)));
        return new BloomFilter(m, k);
    }

    /**
     * Restores a filter from its serialized bits.
     *
     * @param json - The bit width, hash count, buckets, and optional insertion count.
     * @returns A filter with the restored bits.
     */
    static fromJSON(json: { bits: number; hashes: number; buckets: ArrayLike<number>; count?: number }): BloomFilter {
        const filter = new BloomFilter(json.bits, json.hashes);
        const src = json.buckets;
        const length = filter.#buckets.length;
        for (let i = 0; i < length; i++) {
            filter.#buckets[i] = src[i] >>> 0;
        }
        filter.#count = json.count ?? 0;
        return filter;
    }

    #locations(value: unknown): number[] {
        const key = toKey(value);
        const h1 = fnv1a32(key);
        const h2 = (fnv1a32(key + '\u0000' + key.length) | 1) >>> 0; // odd step, unsigned
        const out: number[] = [];
        for (let i = 0; i < this.#hashes; i++) {
            out.push((h1 + i * h2) % this.#bits);
        }
        return out;
    }

    /**
     * Adds a value to the filter.
     *
     * @param value - The value to record; hashed through its string form.
     * @returns This filter, for chaining.
     */
    add(value: unknown): this {
        for (const loc of this.#locations(value)) {
            this.#buckets[loc >>> 5] |= 1 << (loc & 31);
        }
        this.#count++;
        return this;
    }

    /**
     * Tests whether a value may have been added.
     *
     * @param value - The value to test.
     * @returns `false` when definitely absent; `true` when possibly present.
     */
    has(value: unknown): boolean {
        for (const loc of this.#locations(value)) {
            if ((this.#buckets[loc >>> 5] & (1 << (loc & 31))) === 0) return false;
        }
        return true;
    }

    /**
     * Clears every bit and resets the insertion count.
     */
    clear(): void {
        this.#buckets.fill(0);
        this.#count = 0;
    }

    /**
     * Returns the JSON form.
     *
     * @returns The bit width, hash count, packed buckets, and insertion count.
     */
    toJSON(): BloomFilterJSON {
        return {
            bits: this.#bits,
            hashes: this.#hashes,
            buckets: Array.from(this.#buckets),
            count: this.#count,
        };
    }

    /**
     * Summarizes the filter.
     *
     * @returns The bit width, hash count, and insertion count.
     */
    toString(): string {
        return `BloomFilter(bits=${this.#bits}, hashes=${this.#hashes}, size=${this.#count})`;
    }

    /**
     * Compares bit width, hash count, buckets, and insertion count.
     *
     * @param value - The candidate to compare against.
     * @returns `true` when both filters hold identical state.
     */
    equals(value: unknown): boolean {
        if (!(value instanceof BloomFilter)) return false;
        return JSON.stringify(value.toJSON()) === JSON.stringify(this.toJSON());
    }
}
