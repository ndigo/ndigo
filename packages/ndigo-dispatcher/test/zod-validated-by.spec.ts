/**
 * The schema seam: `validatedBy` exposes the Zod schema on the
 * extractor and on the resolved {@link MethodParameter}, for generation-time
 * introspection (OpenAPI), without changing resolution behavior.
 */
import { describe, it, expect } from 'vitest';
import '@tsmetadata/polyfill';
import { z } from 'zod';
import { blankToAbsent, validatedBy, validatedBody, validatedQuery, validateParameters } from '../src/zod-validated-by';
import { ParameterConversionError } from '../src/error';
import { bodyValue, queryValue, headerValue } from '../src/parameter-factories';
import { parameters, resolveParameters, getMethodParameter, storeResolvedParameters } from '../src/parameters';
import { postMapping } from '../src/http-method-mapping';
import { MethodParameter, MethodParameterType } from '../src/parameter-types';

const EchoSchema = z.object({ message: z.string().min(1), count: z.coerce.number().int() });

class EchoController {
    @postMapping('/echo')
    @parameters({ data: validatedBody(EchoSchema), trace: headerValue('x-trace') })
    echo(data: z.infer<typeof EchoSchema>, trace: string | undefined) {
        return { data, trace };
    }
}

describe('Zod schema seam', () => {
    describe('validatedBy', () => {
        it('attaches the caller schema to the returned extractor', () => {
            const extractor = validatedBy(EchoSchema, bodyValue('data'));
            expect(extractor.schema).toBe(EchoSchema);
            // No schema on raw extractors.
            expect(bodyValue('data').schema).toBeUndefined();
        });

        it('keeps validation wired through convert', () => {
            const extractor = validatedBy(EchoSchema, bodyValue('data'));
            expect(extractor.convert?.({ message: 'hi', count: '3' })).toEqual({ message: 'hi', count: 3 });
            expect(() => extractor.convert?.({ message: '', count: '3' })).toThrow(/message/);
        });

        it('validatedBody / validatedQuery carry the schema', () => {
            expect(validatedBody(EchoSchema).schema).toBe(EchoSchema);
            expect(validatedQuery(EchoSchema).schema).toBe(EchoSchema);
        });

        it('validateParameters attaches the schema to every mapped extractor', () => {
            const map = validateParameters(EchoSchema, {
                data: bodyValue(),
                lang: queryValue('lang'),
            });
            expect(map.data.schema).toBe(EchoSchema);
            expect(map.lang.schema).toBe(EchoSchema);
        });
    });

    describe('MethodParameter threading', () => {
        it('resolveParameters / getMethodParameter carry the schema + convert', () => {
            const resolved = resolveParameters(EchoController.prototype, 'echo', EchoController.prototype.echo);
            expect(resolved).toHaveLength(2);
            const [data, trace] = resolved;
            expect(data.type.toString()).toBe('body:value');
            expect(data.schema).toBe(EchoSchema);
            expect(trace.schema).toBeUndefined();
            // The mapping stores resolved parameters at registration; the
            // retrieval API must return exactly what was stored.
            storeResolvedParameters(EchoController.prototype, 'echo', resolved);
            expect(getMethodParameter(EchoController.prototype, 'echo')).toEqual(resolved);
        });

        it('MethodParameter.toJSON excludes the schema', () => {
            const parameter = new MethodParameter(
                MethodParameterType.BODY,
                'data',
                true,
                null,
                undefined,
                null,
                undefined,
                'data',
                undefined,
                EchoSchema
            );
            const json = parameter.toJSON();
            expect(json.schema).toBeUndefined();
            expect(json.name).toBe('data');
            expect(json.required).toBe(true);
        });
    });
});

describe('validation failure labels', () => {
    const SearchSchema = z.object({ severity: z.enum(['low', 'high']) });

    /** Converts a value, returning the thrown {@link ParameterConversionError}. */
    function thrownBy(extractor: { convert?: (value: unknown) => unknown }, value: unknown): ParameterConversionError {
        try {
            extractor.convert?.(value);
        } catch (error) {
            expect(error).toBeInstanceOf(ParameterConversionError);
            return error as ParameterConversionError;
        }
        throw new Error('expected the conversion to throw');
    }

    it('reports the label in the 422 detail', () => {
        const extractor = validatedQuery(SearchSchema, 'incident-search');
        const thrown = thrownBy(extractor, {});
        // The 422 detail names the bound parameter, not an empty slot.
        expect(thrown.message).toBe(
            'Failed to convert validated parameter \'incident-search\': severity: Invalid option: expected one of "low"|"high"'
        );
    });

    it('falls back to the bound source when unlabeled', () => {
        expect(thrownBy(validatedQuery(SearchSchema), {}).message).toContain("validated parameter 'query':");
        expect(thrownBy(validatedBody(SearchSchema), {}).message).toContain("validated parameter 'body':");
    });

    it('keeps named extractors on their own name', () => {
        expect(thrownBy(validatedBy(SearchSchema, queryValue('severity')), {}).message).toContain(
            "validated parameter 'severity':"
        );
    });
});

describe('blankToAbsent', () => {
    const SearchSchema = z.object({
        severity: z.enum(['low', 'high']).optional(),
        page: z.coerce.number().default(1),
    });

    it('coerces blank form values to absent so forms share the JSON schema', () => {
        const wrapped = blankToAbsent(SearchSchema);
        // A blank "Any" select submits `severity=`; parseQueryString preserves
        // the empty value, and the shared schema alone would 422 on it.
        expect(wrapped.parse({ severity: '', page: '' })).toEqual({ page: 1 });
        // JSON clients (absent keys) and real values parse unchanged.
        expect(wrapped.parse({})).toEqual({ page: 1 });
        expect(wrapped.parse({ severity: 'low', page: '3' })).toEqual({ severity: 'low', page: 3 });
    });

    it('normalizes nested records and arrays without mutating the bound value', () => {
        const wrapped = blankToAbsent(
            z.object({
                filter: z.object({ tag: z.string().optional() }).optional(),
                tags: z.array(z.string().optional()).optional(),
            })
        );
        const input = { filter: { tag: '' }, tags: ['a', ''] };
        const parsed = wrapped.parse(input) as { filter: { tag?: string }; tags: Array<string | undefined> };
        expect(parsed.filter).toEqual({});
        expect(parsed.tags).toHaveLength(2);
        expect(parsed.tags[1]).toBeUndefined();
        // The request's own record is untouched (binding may reuse it).
        expect(input).toEqual({ filter: { tag: '' }, tags: ['a', ''] });
    });

    it('stays transparent through validatedQuery', () => {
        const extractor = validatedQuery(blankToAbsent(SearchSchema));
        expect(extractor.convert?.({ severity: '', page: '' })).toEqual({ page: 1 });
        expect(extractor.convert?.({ severity: 'low', page: '2' })).toEqual({ severity: 'low', page: 2 });
    });
});
