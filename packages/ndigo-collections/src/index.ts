/**
 * Data structures for the Ndigo framework: heaps, tries, radix trees,
 * multi-value maps, and probabilistic sketches.
 *
 * @example
 * ```ts
 * import { Heap, MultiValueMap, Trie } from '@ndigo/collections';
 *
 * const trie = new Trie<string>();
 * trie.insert('cargo', 'crate');
 *
 * const index = new MultiValueMap<string, number>();
 * index.add('cargo', 7);
 *
 * const heap = new Heap<number>();
 * heap.push(3).push(1);
 *
 * console.log(trie.search('cargo')); // 'crate'
 * console.log(index.get('cargo'));   // [7]
 * console.log(heap.peek());          // 1
 * ```
 */

export * from './heap.js';
export * from './trie.js';
export * from './bloom-filter.js';
export * from './count-min-sketch.js';
export * from './multi-value-map.js';
export * from './tree-node.js';
export * from './radix-tree.js';
