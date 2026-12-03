/**
 */
import { tagMapping } from '../../src/tag-mapping';

/**
 * A component module fixture for lazy `WebComponentViewResolver` resolution:
 * the class is a named (not default) export carrying `@tagMapping` metadata,
 * and importing the module defines the element as a side effect.
 */

@tagMapping('sample-tag')
export class SampleComponent extends HTMLElement {}

export const SAMPLE_EXPORT = 'exported';
