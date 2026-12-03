/**
 * `<nd-text>` — one styled text run for agent-composed surfaces.
 *
 * A display primitive: light DOM, styled entirely by its `variant` attribute
 * through `nd-text.css`, with no behaviour of its own. The A2UI component map
 * renders the A2UI `Text` component as this element.
 */
import { defineElement, NdElement } from '@/lib/base-element';

/** `<nd-text>` — one styled text run; `variant` selects the size step. */
export class NdText extends NdElement {}

defineElement('nd-text', NdText);
