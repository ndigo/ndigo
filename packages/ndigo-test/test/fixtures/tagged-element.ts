/**
 * Fixture for the multi-boot `bootBrowserEntry` recipe: registers a custom
 * element through `@tagMapping` when this module is evaluated.
 */
import { tagMapping } from '@ndigo/view-webcomponent';

/**
 * A minimal tagged element.
 */
@tagMapping('ndigo-test-tagged-element')
export class TaggedTestElement extends HTMLElement {}
