/**
 * Extracts the valid `data-variant` names an item documents or styles.
 */
import { readRegistryFile } from './registry.js';
import type { LocatedRegistryItem } from './registry-types.js';

const dataVariantSelector = /\[\s*data-variant\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s\]'"]+))\s*\]/gu;
const variantHeader = /^(?:data-)?variant$/iu;
const tableDivider = /^:?-{3,}:?$/u;

/**
 * Reads variant names from a README table whose first column is `data-variant`.
 * @param readme - README body, or `undefined` when absent.
 * @returns Unique variant names in documented order.
 *
 * @example
 * ```ts
 * variantsFromReadme(readme);
 * ```
 */
export function variantsFromReadme(readme: string | undefined): string[] {
    if (readme === undefined) return [];
    const lines = readme.split(/\r?\n/u);
    const variants: string[] = [];
    let index = 0;
    while (index < lines.length) {
        const header = splitTableRow(lines[index] ?? '');
        if (header.length < 2 || !variantHeader.test(normalizeHeader(header[0] ?? ''))) {
            index += 1;
            continue;
        }
        index += 1;
        if (index < lines.length && isDividerRow(lines[index] ?? '')) index += 1;
        while (index < lines.length) {
            const cells = splitTableRow(lines[index] ?? '');
            if (cells.length === 0) break;
            const variant = variantFromCell(cells[0] ?? '');
            if (variant !== undefined && !variants.includes(variant)) variants.push(variant);
            index += 1;
        }
    }
    return variants;
}

/**
 * Reads variant names from `[data-variant='...']` CSS attribute selectors.
 * @param css - CSS source.
 * @returns Unique variant names in stylesheet order.
 *
 * @example
 * ```ts
 * variantsFromCss(css);
 * ```
 */
export function variantsFromCss(css: string): string[] {
    const variants: string[] = [];
    const selectors = css.replace(/\/\*[\s\S]*?\*\//gu, '');
    for (const match of selectors.matchAll(dataVariantSelector)) {
        const variant = match[1] ?? match[2] ?? match[3];
        if (variant !== undefined && !variants.includes(variant)) variants.push(variant);
    }
    return variants;
}

/**
 * Reads an item's valid variants, preferring documented README order and
 * appending any CSS-only selectors.
 * @param item - Registry item whose README and CSS files to inspect.
 * @param readme - Already-loaded README body, when available.
 * @returns Unique variant names.
 *
 * @example
 * ```ts
 * await readRegistryVariants(item, readme);
 * ```
 */
export async function readRegistryVariants(item: LocatedRegistryItem, readme?: string): Promise<string[]> {
    const variants = variantsFromReadme(readme);
    const cssFiles = (item.files ?? []).filter((file) => /\.css$/iu.test(file.path));
    const sources = await Promise.all(cssFiles.map((file) => readRegistryFile(item, file)));
    for (const css of sources) {
        for (const variant of variantsFromCss(css)) {
            if (!variants.includes(variant)) variants.push(variant);
        }
    }
    return variants;
}

function splitTableRow(line: string): string[] {
    const trimmed = line.trim();
    if (!trimmed.startsWith('|')) return [];
    return trimmed
        .replace(/^\|/u, '')
        .replace(/\|$/u, '')
        .split('|')
        .map((cell) => cell.trim());
}

function normalizeHeader(cell: string): string {
    return cell.replace(/`/gu, '').trim().toLowerCase();
}

function isDividerRow(line: string): boolean {
    const cells = splitTableRow(line);
    return cells.length > 0 && cells.every((cell) => tableDivider.test(cell));
}

function variantFromCell(cell: string): string | undefined {
    const code = /`([^`]+)`/u.exec(cell)?.[1];
    const token = (code ?? cell)
        .trim()
        .split(/[\s(]/u)[0]
        ?.replace(/[.,;:]/gu, '');
    return token === undefined || token.length === 0 ? undefined : token;
}
