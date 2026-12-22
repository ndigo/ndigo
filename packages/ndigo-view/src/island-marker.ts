/**
 * Pure island-marker helpers shared by the server renderer and the browser.
 *
 * This module imports nothing: it is the browser-safe core behind both
 * `IslandView` and the `@ndigo/view/islands` entry.
 */

/**
 * Escapes a string for safe embedding in a double-quoted HTML attribute.
 *
 * @param value - The raw value.
 * @returns The value with HTML metacharacters entity-escaped.
 */
export const escapeAttributeValue = (value: string): string =>
    value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Serializes a view model into a JSON string safe to embed in an HTML attribute.
 *
 * @param model - The model to serialize.
 * @returns The JSON string with HTML entities escaped.
 *
 * @example
 * ```ts
 * serializeModel();
 * ```
 */
export function serializeModel(model: unknown): string {
    const json = JSON.stringify(model ?? null);
    return escapeAttributeValue(json);
}

/**
 * Parses a serialized island model back into a JS value.
 *
 * The input MUST already be the browser-delivered, ONE-LEVEL-decoded attribute
 * value: the HTML parser decodes `&quot;`/`&amp;`/`&lt;`/`&gt;` when it reads
 * `data-ndigo-model`, so this function treats `raw` as plain JSON and parses it
 * directly. Decoding a second time here would corrupt any model text that was
 * entity-escaped by {@link serializeModel} (e.g. a literal `&lt;script&gt;`
 * would become a live element after hydration).
 *
 * @param raw - The `data-ndigo-model` attribute value as returned by
 *   `getAttribute` (one-level HTML-decoded by the DOM parser).
 * @returns The parsed model, or `null` when absent/invalid.
 *
 * @example
 * ```ts
 * parseModel();
 * ```
 */
export function parseModel(raw: string | undefined): unknown {
    if (!raw) return null;
    try {
        return JSON.parse(raw);
    } catch {
        return null;
    }
}

/**
 * Pattern for a valid custom-element tag name (the autonomous-custom-element
 * subset of the HTML "valid custom element name" grammar): a lowercase ASCII
 * letter, then name characters with at least one hyphen. Uppercase, leading
 * hyphens, spaces, and markup metacharacters are rejected — the name is
 * interpolated raw into generated markup, so an unvalidated name is an
 * injection vector.
 *
 * Deliberately a strict ASCII subset: the spec's non-ASCII PCENChar range
 * (e.g. `x-føø`, `x-你好`) is rejected until the grammar is widened — see
 * {@link isValidCustomElementName} (VIEW-6).
 */
export const customElementNamePattern = /^[a-z][a-z0-9._]*-[a-z0-9._-]*$/;

/**
 * Custom element names the platform reserves for built-in elements; the HTML
 * spec forbids registering these as custom elements.
 */
const RESERVED_CUSTOM_ELEMENT_NAMES: Record<string, true> = {
    'annotation-xml': true,
    'color-profile': true,
    'font-face': true,
    'font-face-src': true,
    'font-face-uri': true,
    'font-face-format': true,
    'font-face-name': true,
    'missing-glyph': true,
};

/**
 * Returns whether `name` is a valid, non-reserved custom-element tag name.
 *
 * The check is intentionally stricter than the platform grammar: only ASCII
 * names are accepted (see `customElementNamePattern`), so a
 * spec-valid non-ASCII component name is rejected (VIEW-6 — widen the
 * grammar when a real consumer needs it).
 *
 * @param name - The candidate tag name.
 * @returns `true` when the name may be used as a custom element tag.
 *
 * @example
 * ```ts
 * isValidCustomElementName();
 * ```
 */
export function isValidCustomElementName(name: string): boolean {
    return customElementNamePattern.test(name) && !(name in RESERVED_CUSTOM_ELEMENT_NAMES);
}
