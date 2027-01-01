/**
 * Dynamic conditional GET end to end through MockHTTP.
 */
// @vitest-environment node
import { describe, expect, test } from 'vitest';
import { MediaTypes } from '@ndigo/core';
import {
    getMapping,
    HANDLER_MAPPING,
    ModelAndView,
    requestMapping,
    type RouteHandlerInterceptor,
} from '@ndigo/dispatcher';
import { getRequestHeader, type Route } from '@ndigo/router';
import { ConditionalJSONView, conditionalGet, type ProducerView, type RenderResult } from '@ndigo/view';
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

@requestMapping('/items')
class ItemsController {
    @getMapping('/')
    list(): ModelAndView {
        return new ModelAndView(
            new ConditionalJSONView({
                cacheControl: 'public, max-age=0, must-revalidate',
                contentType: 'application/json; charset=utf-8',
            }),
            { items: ['a', 'b'] }
        );
    }

    @getMapping('/private')
    privateList(): ModelAndView {
        return new ModelAndView(
            new ConditionalJSONView({
                cacheControl: 'private, max-age=0, must-revalidate',
                vary: 'Cookie',
                scope: 'user-1',
            }),
            { items: [] }
        );
    }
}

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

describe('ConditionalJSONView through MockHTTP', () => {
    test('serves conditional JSON with exact 200-only Content-Type and private scoped policy', async () => {
        const app = bootNodeApp([ItemsController]);
        try {
            const mock = new MockHTTP(app);
            const first = await mock.get('/items').exec();
            expect(first.response.status).toBe(200);
            expect(first.response.headers['content-type']).toBe('application/json; charset=utf-8');
            expect(first.response.headers['cache-control']).toBe('public, max-age=0, must-revalidate');
            expect(first.text()).toBe('{"items":["a","b"]}');
            const etag = String(first.response.headers['etag']);
            expect(etag).toMatch(/^"[0-9a-f]{64}"$/);

            const revalidated = await mock.get('/items').headers({ 'If-None-Match': etag }).exec();
            expect(revalidated.response.status).toBe(304);
            expect(revalidated.response.body).toBeUndefined();
            expect(revalidated.response.headers['etag']).toBe(etag);
            expect(revalidated.response.headers['cache-control']).toBe('public, max-age=0, must-revalidate');
            expect(revalidated.response.headers['content-type']).toBeUndefined();
            expect(revalidated.response.headers['content-length']).toBeUndefined();

            const head = await mock.request({ method: 'HEAD', path: '/items' });
            expect(head.response.status).toBe(200);
            expect(head.response.headers['etag']).toBe(etag);
            expect(head.response.body).toBeUndefined();

            const headMatch = await mock.request({
                method: 'HEAD',
                path: '/items',
                headers: { 'If-None-Match': etag },
            });
            expect(headMatch.response.status).toBe(304);

            const privateRead = await mock.get('/items/private').exec();
            expect(privateRead.response.status).toBe(200);
            expect(privateRead.response.headers['cache-control']).toBe('private, max-age=0, must-revalidate');
            expect(privateRead.response.headers['vary']).toBe('Cookie');
        } finally {
            app.close();
        }
    });
});

describe('response-transform interceptor through MockHTTP', () => {
    test('wraps plain JSON routes with ConditionalJSONView from one interceptor', async () => {
        @requestMapping('/plain')
        class PlainController {
            @getMapping('/a')
            a(): { a: number } {
                return { a: 1 };
            }

            @getMapping('/b')
            b(): { b: number } {
                return { b: 2 };
            }
        }

        const app = bootNodeApp([PlainController]);
        try {
            const interceptor: RouteHandlerInterceptor = {
                preHandle: () => true,
                postHandle: () => undefined,
                completeHandle: () => undefined,
                transformResult: (route, _handler, result) => {
                    if (route.method !== 'GET' && route.method !== 'HEAD') return undefined;
                    if (result instanceof ModelAndView) return undefined;
                    return new ModelAndView(
                        new ConditionalJSONView({ cacheControl: 'public, max-age=0, must-revalidate' }),
                        result as object
                    );
                },
            };
            const mapping = app.context.getValue(HANDLER_MAPPING) as {
                interceptors: RouteHandlerInterceptor[];
            };
            mapping.interceptors.push(interceptor);

            const mock = new MockHTTP(app);
            const paths = ['/plain/a', '/plain/b'] as const;
            const bodies = ['{"a":1}', '{"b":2}'] as const;
            const first = await Promise.all(paths.map((path) => mock.get(path).exec()));
            first.forEach((response, index) => {
                expect(response.response.status).toBe(200);
                expect(response.text()).toBe(bodies[index]);
                expect(response.response.headers['cache-control']).toBe('public, max-age=0, must-revalidate');
                expect(String(response.response.headers['etag'])).toMatch(/^"[0-9a-f]{64}"$/);
            });

            const revalidated = await Promise.all(
                paths.map((path, index) =>
                    mock
                        .get(path)
                        .headers({ 'If-None-Match': String(first[index]?.response.headers['etag']) })
                        .exec()
                )
            );
            for (const response of revalidated) {
                expect(response.response.status).toBe(304);
                expect(response.response.headers['etag']).toBeDefined();
            }
        } finally {
            app.close();
        }
    });
});
