/**
 * Dynamic conditional GET end to end through MockHTTP.
 */
// @vitest-environment node
import { describe, expect, test } from 'vitest';
import { MediaTypes } from '@ndigo/core';
import { getMapping, ModelAndView, requestMapping } from '@ndigo/dispatcher';
import { getRequestHeader, type Route } from '@ndigo/router';
import { conditionalGet, type ProducerView, type RenderResult } from '@ndigo/view';
import { bootNodeApp, MockHTTP } from '../src/index';

class AtomFeedView implements ProducerView {
    readonly lastAccept: string[] = [];

    async renderTo(model: unknown, route: Route): Promise<RenderResult> {
        this.lastAccept.push(getRequestHeader(route, 'Accept') ?? '');
        const title = String((model as { title?: unknown } | null)?.title ?? '');
        const body = `<?xml version="1.0"?><feed><title>${title}</title></feed>`;
        return conditionalGet(
            route,
            {
                mediaType: MediaTypes.APPLICATION_ATOM_XML.withCharset('utf-8'),
                headers: { 'Cache-Control': 'no-cache' },
                body,
            },
            {
                representationHeaders: { 'Content-Type': 'application/atom+xml; charset=utf-8' },
            }
        );
    }
}

const feedView = new AtomFeedView();

@requestMapping('/feed')
class FeedController {
    @getMapping('/atom')
    atom() {
        return new ModelAndView(feedView, { title: 'Incidents' });
    }
}

describe('conditional GET for dynamic views through MockHTTP', () => {
    test('serves an ETag, answers matching If-None-Match with a bodyless 304, and re-serves on mismatch', async () => {
        const app = bootNodeApp([FeedController]);
        try {
            const mock = new MockHTTP(app);
            const first = await mock.get('/feed/atom').headers({ Accept: 'application/atom+xml' }).exec();

            expect(first.response.status).toBe(200);
            expect(first.response.headers['content-type']).toBe('application/atom+xml; charset=utf-8');
            expect(first.response.headers['cache-control']).toBe('no-cache');
            const etag = String(first.response.headers['etag']);
            expect(etag).toMatch(/^"[0-9a-f]{64}"$/);
            expect(first.text()).toContain('<title>Incidents</title>');
            expect(feedView.lastAccept).toContain('application/atom+xml');

            const revalidated = await mock.get('/feed/atom').headers({ 'If-None-Match': etag }).exec();
            expect(revalidated.response.status).toBe(304);
            expect(revalidated.response.body).toBeUndefined();
            expect(revalidated.response.headers['etag']).toBe(etag);
            expect(revalidated.response.headers['cache-control']).toBe('no-cache');
            expect(revalidated.response.headers['content-type']).toBeUndefined();

            const weakList = await mock
                .get('/feed/atom')
                .headers({ 'if-none-match': `"old", W/${etag}` })
                .exec();
            expect(weakList.response.status).toBe(304);

            const mismatch = await mock.get('/feed/atom').headers({ 'if-none-match': '"stale"' }).exec();
            expect(mismatch.response.status).toBe(200);
            expect(mismatch.response.headers['etag']).toBe(etag);
            expect(mismatch.text()).toContain('<title>Incidents</title>');

            const head = await mock.request({ method: 'HEAD', path: '/feed/atom' });
            expect(head.response.status).toBe(200);
            expect(head.response.headers['etag']).toBe(etag);
            expect(head.response.body).toBeUndefined();
        } finally {
            app.close();
        }
    });
});
