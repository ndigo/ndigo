// @vitest-environment node
import { describe, expect, test } from 'vitest';
import { PathRoute } from '@ndigo/router';
import { ResponseEntity, ResponseEntityView, ResponseStatus, ResponseStatuses, buildCookie } from '../src/index';

/**
 * App-facing contract: the statics forward custom headers, and the status
 * vocabulary is reachable through `@ndigo/platform-node` alone.
 */
describe('ResponseEntity', () => {
    const headers = {
        'Content-Type': 'text/csv',
        'Content-Disposition': 'attachment; filename="rows.csv"',
    };

    test('ok carries a body and custom headers into the rendered document', async () => {
        const entity = ResponseEntity.ok('id,name\r\n1,Jane', headers);
        const document = await new ResponseEntityView().renderTo(entity, new PathRoute('/rows.csv'));

        expect(entity.status.code).toBe(200);
        expect(document.status).toBe(200);
        expect(document.headers?.['Content-Type']).toBe('text/csv');
        expect(document.headers?.['Content-Disposition']).toBe(headers['Content-Disposition']);
        expect(document.body).toBe('id,name\r\n1,Jane');
    });

    test('ok carries multiple Set-Cookie values as an array', async () => {
        const cookies = [buildCookie('lang', 'fr'), buildCookie('theme', 'dark')];
        const entity = ResponseEntity.ok('ok', { 'Set-Cookie': cookies });
        const document = await new ResponseEntityView().renderTo(entity, new PathRoute('/'));

        expect(document.headers?.['Set-Cookie']).toEqual([
            'lang=fr; Path=/; SameSite=Lax',
            'theme=dark; Path=/; SameSite=Lax',
        ]);
    });

    test('seeOther and redirect carry Location', () => {
        const prg = ResponseEntity.seeOther('/incidents/7/live');
        expect(prg.status.code).toBe(303);
        expect(prg.headers).toEqual({ Location: '/incidents/7/live' });

        const temporary = ResponseEntity.redirect('/login', ResponseStatuses.TEMPORARY_REDIRECT);
        expect(temporary.status.code).toBe(307);
        expect(temporary.headers['Location']).toBe('/login');

        // 302 is the default.
        expect(ResponseEntity.redirect('/home').status.code).toBe(302);
    });

    test('every static accepts response headers', () => {
        const entities = [
            ResponseEntity.ok('ok', headers),
            ResponseEntity.created({ id: 1 }, headers),
            ResponseEntity.accepted({ id: 1 }, headers),
            ResponseEntity.noContent(headers),
            ResponseEntity.notFound(headers),
            ResponseEntity.badRequest({ error: 'bad' }, headers),
            ResponseEntity.unauthorized({ error: 'auth' }, headers),
            ResponseEntity.forbidden({ error: 'forbidden' }, headers),
            ResponseEntity.methodNotAllowed({ error: 'method' }, headers),
            ResponseEntity.notAcceptable({ error: 'accept' }, headers),
            ResponseEntity.unsupportedMediaType({ error: 'media' }, headers),
            ResponseEntity.unprocessableEntity({ error: 'entity' }, headers),
            ResponseEntity.tooManyRequests({ error: 'rate' }, headers),
            ResponseEntity.serviceUnavailable({ error: 'down' }, headers),
            ResponseEntity.internalServerError({ error: 'boom' }, headers),
        ];

        for (const entity of entities) {
            expect(entity.headers).toEqual(headers);
        }
    });

    test('accepted carries 202 with an optional body', () => {
        const withBody = ResponseEntity.accepted({ queued: true });
        const withoutBody = ResponseEntity.accepted();

        expect(withBody.status.code).toBe(202);
        expect(withBody.body).toEqual({ queued: true });
        expect(withoutBody.status.code).toBe(202);
        expect(withoutBody.body).toBeUndefined();
    });

    test('re-exports the status vocabulary from the package entry', () => {
        expect(ResponseStatuses.OK.code).toBe(200);
        expect(ResponseStatus.for(200, 'OK')).toBe(ResponseStatuses.OK);
    });
});
