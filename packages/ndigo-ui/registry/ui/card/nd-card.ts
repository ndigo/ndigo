/**
 * `<nd-card>` — the card's element form.
 *
 * Adds the `.nd-card` surface class the item documents and stays a plain
 * container for the BEM parts (`.nd-card__header`, `__media`, `__content`,
 * `__footer`), so an agent-composed surface can nest `nd-text` runs and other
 * elements without hand-authored class attributes.
 */
import { defineElement, NdElement } from '@/lib/base-element';

/** `<nd-card>` — a content surface container. */
export class NdCard extends NdElement {
    /** Applies the surface class so the item's CSS styles the element. */
    onConnect(): void {
        this.classList.add('nd-card');
    }
}

defineElement('nd-card', NdCard);
