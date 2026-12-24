/**
 * MockHTTP render-phase dispatch-error parity (#1323): a failure the dispatcher
 * records on the route (view resolution, negotiation, a render throw) is
 * finalized like the live `NodeHTTPServerAdapter` instead of returning an
 * empty 200.
 */
// @vitest-environment node
import { describe, expect, test } from 'vitest';
import { getMapping, ModelAndView, requestMapping } from '@ndigo/dispatcher';
import { MediaTypes } from '@ndigo/core';
import { NotAcceptableError } from '@ndigo/view';
import { bootNodeApp, MockHTTP, type NdigoTestApp } from '../src/index';

@requestMapping('/render')
class RenderController {
    @getMapping('/missing')
    missing() {
        // No resolver claims 'report' (not a custom-element tag) → NoViewFoundError.
        return new ModelAndView('report', { rows: [] });
    }

    @getMapping('/not-acceptable')
    notAcceptable() {
        return new ModelAndView('negotiated', { rows: [] });
    }

    @getMapping('/boom')
    boom() {
        return new ModelAndView('boom', { rows: [] });
    }
}

function boot(): { app: NdigoTestApp; mockHTTP: MockHTTP } {
    const app = bootNodeApp([RenderController]);
    // Prepended so the test resolver decides before the platform's IslandViewResolver.
    app.dispatcher.viewResolvers.unshift({
        resolveViewName: async (name: string) => {
            if (name === 'negotiated') {
                throw new NotAcceptableError(name, [MediaTypes.APPLICATION_XML]);
            }
            if (name === 'boom') {
                throw new Error('view exploded');
            }
            return null;
        },
    });
    return { app, mockHTTP: new MockHTTP(app) };
}

describe('MockHTTP render-phase dispatch-error parity', () => {
    test('a missing view finalizes as the live 404 problem document', async () => {
        const { app, mockHTTP } = boot();
        try {
            const res = await mockHTTP.get('/render/missing').exec();
            expect(res.response.status).toBe(404);
            expect(res.response.headers['content-type']).toContain('application/problem+json');
            expect(res.json()).toMatchObject({
                type: 'urn:ndigo:not-found',
                title: 'Not Found',
                status: 404,
            });
        } finally {
            app.close();
        }
    });

    test('a NotAcceptableError from view resolution finalizes as 406 application/problem+json', async () => {
        const { app, mockHTTP } = boot();
        try {
            const res = await mockHTTP.get('/render/not-acceptable').exec();
            expect(res.response.status).toBe(406);
            expect(res.response.headers['content-type']).toContain('application/problem+json');
            expect(res.json()).toMatchObject({
                type: 'urn:ndigo:not-acceptable',
                title: 'Not Acceptable',
                status: 406,
            });
        } finally {
            app.close();
        }
    });

    it('a plain render error finalizes as 500 without leaking its message', async () => {
        const { app, mockHTTP } = boot();
        try {
            const res = await mockHTTP.get('/render/boom').exec();
            expect(res.response.status).toBe(500);
            expect(res.response.headers['content-type']).toContain('application/problem+json');
            expect(res.json()).toMatchObject({
                type: 'urn:ndigo:internal-error',
                title: 'Internal Server Error',
                status: 500,
            });
            expect(res.text()).not.toContain('view exploded');
        } finally {
            app.close();
        }
    });
});
