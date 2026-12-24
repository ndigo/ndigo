/**
 * CSV view that serializes models to comma-separated values.
 */
import { MediaTypes } from '@ndigo/core';
import { AbstractSerializingView } from './abstract-serializing-view.js';

/**
 * Projects one CSV cell before it is stringified and escaped.
 *
 * @param value - The raw field value (may be `undefined`/`null`, an object, a `Date`, …).
 * @param column - The column name.
 * @param record - The whole record being written.
 * @returns The cell value; `null`/`undefined` become an empty cell, anything
 *   else is written with `String(...)`.
 *
 * @example
 * ```ts
 * const format: CSVValueFormatter = (value, column) =>
 *     column === 'archived' ? (value === null ? 'no' : 'yes') : value;
 * ```
 */
export type CSVValueFormatter = (value: unknown, column: string, record: Record<string, unknown>) => unknown;

/**
 * Construction options for {@link CSVView}.
 *
 * @example
 * ```ts
 * const value: CSVViewInit = { columns: ['id', 'name'], records: 'rows' };
 * ```
 */
export interface CSVViewInit {
    /**
     * Column order for the header and every row. When omitted, the columns
     * are derived from the first record's keys (`Object.keys(records[0])`),
     * so an empty record list produces an empty document (no header).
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

    /**
     * Optional cell projection, called once per cell with the raw value, the
     * column name, and the record. Without it every value is written as
     * `String(value ?? '')` — which renders a nested object as
     * `[object Object]`; supply `format` to flatten or reformat such cells
     * without subclassing.
     */
    format?: CSVValueFormatter;
}

/**
 * A view that encodes an array of record objects as a CSV document
 * (`text/csv`), RFC 4180-style: a header row, `\r\n` row endings, and
 * quoting of fields containing the delimiter, double quotes, or line breaks.
 *
 * Cell values use `String(value ?? '')` unless a `format` projection is
 * configured. Columns come from `init.columns`, or from the first record's
 * keys when omitted: an empty record list with no `columns` renders an empty
 * document, while explicit `columns` still render the header row.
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
    readonly #format?: CSVValueFormatter;

    constructor(init: CSVViewInit = {}) {
        super();
        this.mediaType = MediaTypes.TEXT_CSV?.withCharset('UTF-8') ?? null;
        this.#columns = init.columns;
        this.#delimiter = init.delimiter ?? ',';
        this.#records = init.records;
        this.#format = init.format;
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
            const fields = record as Record<string, unknown>;
            const row = columns.map((column) => {
                const raw = fields[column];
                // The optional projection turns nested/derived values into text;
                // without it `String(value ?? '')` renders objects as [object Object].
                const projected = this.#format ? this.#format(raw, column, fields) : raw;
                return this.#escape(String(projected ?? ''));
            });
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
