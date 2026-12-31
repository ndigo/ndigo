/**
 * FACE jsdom fixture self-tests: FormData serialization, form.elements,
 * labels, validity mirroring, reset, and restore.
 */
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { AbstractWebComponent, AsFormAssociated } from '@ndigo/view-webcomponent';
import { installFormAssociatedFixture } from '../src/index';

class FixtureRatingElement extends AsFormAssociated(AbstractWebComponent) {
    render(): void {}
}
customElements.define('fixture-rating', FixtureRatingElement);

const originalFormData = globalThis.FormData;
const originalAttachInternals = HTMLElement.prototype.attachInternals;

const createElement = (): FixtureRatingElement => document.createElement('fixture-rating') as FixtureRatingElement;

describe('installFormAssociatedFixture', () => {
    let restore: () => void;

    beforeEach(() => {
        restore = installFormAssociatedFixture();
    });

    afterEach(() => {
        restore();
    });

    test('FormData serializes FACE values and form.elements includes the element', () => {
        const form = document.createElement('form');
        const label = document.createElement('label');
        label.htmlFor = 'rating-input';
        label.textContent = 'Rating';
        const element = createElement();
        element.id = 'rating-input';
        element.name = 'rating';
        element.setAttribute('value', '5');
        form.append(label, element);
        document.body.append(form);

        try {
            expect(element.form).toBe(form);
            expect(element.internals?.form).toBe(form);
            expect([...form.elements]).toContain(element);
            expect(form.elements.length).toBe(1);
            expect(form.elements.item(0)).toBe(element);
            expect(form.elements.namedItem('rating')).toBe(element);
            expect(element.internals?.labels?.length).toBe(1);

            element.value = '9';
            expect(new FormData(form).get('rating')).toBe('9');
            expect([...new FormData(form).entries()]).toEqual([['rating', '9']]);
        } finally {
            form.remove();
        }
    });

    test('form.reset() restores the authored default through the mixin', () => {
        const form = document.createElement('form');
        const element = createElement();
        element.name = 'rating';
        element.setAttribute('value', '5');
        form.append(element);
        document.body.append(form);

        try {
            element.value = '9';
            expect(new FormData(form).get('rating')).toBe('9');

            form.reset();

            expect(element.value).toBe('5');
            expect(new FormData(form).get('rating')).toBe('5');
        } finally {
            form.remove();
        }
    });

    test('validity state mirrors into the fixture internals', () => {
        const form = document.createElement('form');
        const element = createElement();
        element.name = 'rating';
        element.required = true;
        form.append(element);
        document.body.append(form);

        try {
            expect(element.validity.valueMissing).toBe(true);
            expect(element.internals?.validity?.valueMissing).toBe(true);
            expect(element.internals?.validity?.valid).toBe(false);

            element.value = '5';
            expect(element.validity.valid).toBe(true);
            expect(element.internals?.validity?.valid).toBe(true);

            element.setValidity({ badInput: true }, 'Bad input');
            expect(element.validationMessage).toBe('Bad input');
            expect(element.internals?.validationMessage).toBe('Bad input');
        } finally {
            form.remove();
        }
    });

    test('restore reinstitutes the previous globals', () => {
        expect(globalThis.FormData).not.toBe(originalFormData);
        expect(HTMLElement.prototype.attachInternals).not.toBe(originalAttachInternals);

        restore();

        expect(globalThis.FormData).toBe(originalFormData);
        expect(HTMLElement.prototype.attachInternals).toBe(originalAttachInternals);
    });
});
