/**
 * Browser-safe island entry: the marker helpers without the view graph.
 */
import { describe, test, expect } from 'vitest';
import { isValidCustomElementName, parseModel, serializeModel } from '../src/islands';

describe('@ndigo/view/islands', () => {
    test('round-trips a model through the HTML-escaped attribute form', () => {
        const attribute = serializeModel({ title: 'A & B', items: [1, 2] });

        expect(attribute).not.toContain('<');
        // The HTML parser decodes the entities before getAttribute returns.
        const decoded = attribute.replace(/&quot;/g, '"').replace(/&amp;/g, '&');
        expect(parseModel(decoded)).toEqual({ title: 'A & B', items: [1, 2] });
    });

    test('invalid or absent payloads parse to null', () => {
        expect(parseModel(undefined)).toBeNull();
        expect(parseModel('')).toBeNull();
        expect(parseModel('{not json')).toBeNull();
    });

    test('shares the custom-element name check with the server renderer', () => {
        expect(isValidCustomElementName('todo-app')).toBe(true);
        expect(isValidCustomElementName('TodoApp')).toBe(false);
        expect(isValidCustomElementName('annotation-xml')).toBe(false);
    });
});
