/**
 * End-to-end content negotiation over the real server: a JSON/CSV/TOON view
 * negotiated with only the path-extension strategy (the documented setup)
 * rejects an unsupported Accept header with 406 application/problem+json.
 */
// @vitest-environment node
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { AddressInfo } from 'node:net';
import { MediaType, MediaTypes } from '@ndigo/core';
import { MetadataConfigApplicationContext } from '@ndigo/context';
import { getMapping, ModelAndView, requestMapping } from '@ndigo/dispatcher';
import {
    AbstractSerializingView,
    ContentNegotiationManager,
    ContentNegotiationViewResolver,
    CSVView,
    JSONView,
    PathExtensionContentNegotiationStrategy,
    type View,
    type ViewResolver,
} from '@ndigo/view';
import { NodeAutoConfiguration } from '../src/node-auto-configuration';
import { NodeDispatcher } from '../src/node-dispatcher';
import { NodeHTTPServerAdapter } from '../src/node-http-server-adapter';

/** A minimal TOON representation (the real one lives in `@ndigo/view-toon`). */
class TOONView extends AbstractSerializingView {
    constructor() {
        super();
        this.mediaType = MediaTypes.TEXT_TOON?.withCharset('UTF-8') ?? null;
    }

    protected serialize(model: unknown): string {
        const rows = (model as { rows?: unknown[] }).rows ?? [];
        return `rows: ${rows.length}\n`;
    }
}

@requestMapping('/reports')
class ReportController {
    @getMapping('/release')
    release() {
        return new ModelAndView('report', { rows: [{ id: 1 }] });
    }

    // A path extension is part of the route path: each extension needs its own
    // mapping (see the views guide).
    @getMapping('/release.json')
    releaseJson() {
        return new ModelAndView('report', { rows: [{ id: 1 }] });
    }

    @getMapping('/release.csv')
    releaseCsv() {
        return new ModelAndView('report', { rows: [{ id: 1 }] });
    }

    @getMapping('/release.toon')
    releaseToon() {
        return new ModelAndView('report', { rows: [{ id: 1 }] });
    }
}

describe('content negotiation over HTTP (path-extension strategy only)', () => {
    let adapter: NodeHTTPServerAdapter;
    let base: string;

    beforeAll(async () => {
        const context = new MetadataConfigApplicationContext('negotiation-accept-406');

        const candidate = (view: View): ViewResolver => ({
            resolveViewName: async (name: string) => (name === 'report' ? view : null),
        });
        const resolver = new ContentNegotiationViewResolver(
            new ContentNegotiationManager([
                new PathExtensionContentNegotiationStrategy(
                    new Map<string, MediaType>([
                        ['json', MediaTypes.APPLICATION_JSON],
                        ['csv', MediaTypes.TEXT_CSV],
                        ['toon', MediaTypes.TEXT_TOON],
                    ])
                ),
            ])
        );
        resolver.viewResolvers = [candidate(new JSONView()), candidate(new CSVView()), candidate(new TOONView())];

        context.register(NodeAutoConfiguration);
        context.setValue(ReportController.name, new ReportController());
        context.setValue('viewResolver', resolver);
        context.refresh();

        const dispatcher = context.getValue<NodeDispatcher>('dispatcher');
        adapter = new NodeHTTPServerAdapter(dispatcher);
        await adapter.listen(0, '127.0.0.1');
        const bound = adapter.server as { address(): AddressInfo };
        base = `http://127.0.0.1:${bound.address().port}`;
    });

    afterAll(async () => {
        await adapter?.close();
    });

    test('an unsupported Accept answers 406 application/problem+json', async () => {
        const res = await fetch(`${base}/reports/release`, { headers: { accept: 'application/xml' } });

        expect(res.status).toBe(406);
        expect(res.headers.get('content-type') ?? '').toContain('application/problem+json');
        expect(await res.json()).toMatchObject({
            type: 'urn:ndigo:not-acceptable',
            title: 'Not Acceptable',
            status: 406,
        });
    });

    test('an Accept header that only rejects with q=0 answers 406', async () => {
        const res = await fetch(`${base}/reports/release`, { headers: { accept: 'text/csv;q=0' } });

        expect(res.status).toBe(406);
    });

    test('the documented representations still serve', async () => {
        const json = await fetch(`${base}/reports/release.json`);
        expect(json.status).toBe(200);
        expect(json.headers.get('content-type') ?? '').toContain('application/json');

        const csv = await fetch(`${base}/reports/release.csv`);
        expect(csv.status).toBe(200);
        expect(csv.headers.get('content-type') ?? '').toContain('text/csv');

        const toon = await fetch(`${base}/reports/release.toon`);
        expect(toon.status).toBe(200);
        expect(toon.headers.get('content-type') ?? '').toContain('text/toon');

        // No extension: the Accept header picks the representation.
        const byAccept = await fetch(`${base}/reports/release`, { headers: { accept: 'text/csv' } });
        expect(byAccept.status).toBe(200);
        expect(byAccept.headers.get('content-type') ?? '').toContain('text/csv');
    });
});
