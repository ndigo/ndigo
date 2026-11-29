/**
 * CSV view that serializes models to comma-separated values.
 */
import { MediaTypes } from '@ndigo/core';
import { AbstractSerializingView } from './abstract-serializing-view.js';

/**
 * Construction options for {@link CSVView}.
 *
 * @example
 * ```ts
 * const value = {} as CSVViewOptions;
 * ```
 */
export interface CSVViewOptions {
    /**
     * Column order for the header and every row. When omitted, the columns
     * are derived from the first record's keys.
     */
    columns?: string[];

    /**
     * Field delimiter. Defaults to `,`.
     */
    delimiter?: string;

    /**
     * Model attribute holding the record array. Views receive the whole
     * model map (attribute-style model), so when the records live under a
     * named attribute (e.g. `{ rows: [...] }`), name it here. When omitted,
     * the model itself must be the array.
     */
    records?: string;
}

/**
 * A view that encodes an array of record objects as a CSV document
 * (`text/csv`), RFC 4180-style: a header row, `\r\n` row endings, and
 * quoting of fields containing the delimiter, double quotes, or line breaks.
 *
 * @example
 * ```ts
 * import { CSVView } from '@ndigo/view';
 * import { PathRoute } from '@ndigo/router';
 *
 * const view = new CSVView({ columns: ['id', 'name'] });
 * const records = [
 *     { id: 1, name: 'Ada, Lovelace' },
 *     { id: 2, name: 'Grace' },
 * ];
 * const { body } = await view.renderTo(records, new PathRoute('/people.csv'));
 *
 * console.log(view.mediaType?.toString()); // 'text/csv;charset=UTF-8'
 * console.log(body); // 'id,name\r\n1,"Ada, Lovelace"\r\n2,Grace'
 * ```
 */
export class CSVView extends AbstractSerializingView {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "CSVView".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object CSVView]"
     */
    get [Symbol.toStringTag](): string {
        return 'CSVView';
    }

    readonly #columns?: string[];
    readonly #delimiter: string;
    readonly #records?: string;

    constructor(options: CSVViewOptions = {}) {
        super();
        this.mediaType = MediaTypes.TEXT_CSV?.withCharset('UTF-8') ?? null;
        this.#columns = options.columns;
        this.#delimiter = options.delimiter ?? ',';
        this.#records = options.records;
    }

    /**
     * Serializes the model's records (or the configured `records` field) to CSV.
     *
     * @param model - The data model to serialize.
     * @returns The CSV body.
     */
    protected serialize(model: unknown): string {
        const data = this.#records ? (model as Record<string, unknown> | null | undefined)?.[this.#records] : model;
        const records = Array.isArray(data) ? data : [];
        const columns =
            this.#columns ??
            (records[0] != null && typeof records[0] === 'object'
                ? Object.keys(records[0] as Record<string, unknown>)
                : []);

        const lines: string[] = [];
        if (columns.length > 0) {
            lines.push(columns.map((column) => this.#escape(column)).join(this.#delimiter));
        }

        for (const record of records) {
            if (record == null || typeof record !== 'object') {
                continue;
            }
            const row = columns.map((column) =>
                this.#escape(String((record as Record<string, unknown>)[column] ?? ''))
            );
            lines.push(row.join(this.#delimiter));
        }

        return lines.join('\r\n');
    }

    #escape(value: string): string {
        const needsQuoting =
            value.includes(this.#delimiter) || value.includes('"') || value.includes('\r') || value.includes('\n');
        return needsQuoting ? `"${value.replaceAll('"', '""')}"` : value;
    }
}
