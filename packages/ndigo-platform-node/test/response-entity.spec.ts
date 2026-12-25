// @vitest-environment node
import { describe, expect, test } from 'vitest';
import { PathRoute } from '@ndigo/router';
import {
    ResponseEntity,
    ResponseEntityView,
    ResponseStatus,
    ResponseStatuses,
    buildCookie,
    writeProblem,
} from '../src/index';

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

describe('problem documents', () => {
    /** Collects what a view/render wrote, mirroring the MockHTTP sink. */
    function sink(): {
        headers: Record<string, string | string[]>;
        body: string;
        writeHead(status: number, headers: Record<string, string | string[]>): void;
        end(body?: unknown): void;
    } {
        const captured = { headers: {}, body: '' };
        return {
            get headers() {
                return captured.headers;
            },
            get body() {
                return captured.body;
            },
            writeHead(_status, headers) {
                captured.headers = headers;
            },
            end(body) {
                captured.body = String(body ?? '');
            },
        };
    }

    test('writeProblem ships extension members alongside the reserved ones', () => {
        const res = sink();
        writeProblem(res, {
            type: 'urn:ndigo:conflict',
            title: 'Conflict',
            status: 409,
            detail: 'stale incident',
            instance: '/incidents/7',
            incidentId: '7',
            currentStatus: 'live',
            omitMe: undefined,
        });

        const payload = JSON.parse(res.body) as Record<string, unknown>;
        expect(payload['status']).toBe(409);
        expect(payload['type']).toBe('urn:ndigo:conflict');
        expect(payload['incidentId']).toBe('7');
        expect(payload['currentStatus']).toBe('live');
        expect(payload['omitMe']).toBeUndefined();
        expect(res.headers['Content-Type']).toBe('application/problem+json');
        expect(res.headers['Cache-Control']).toBe('no-store');
        expect(res.headers['Vary']).toBe('Accept');
    });

    test('the entity lane renders extensions and the same cache headers', async () => {
        const entity = new ResponseEntity(
            { type: 'urn:ndigo:conflict', title: 'Conflict', status: 409, detail: 'stale incident', incidentId: '7' },
            ResponseStatuses.CONFLICT,
            { 'Content-Type': 'application/problem+json' }
        );
        const document = await new ResponseEntityView().renderTo(entity, new PathRoute('/incidents/7'));

        expect(document.status).toBe(409);
        const payload = JSON.parse(String(document.body)) as Record<string, unknown>;
        expect(payload['detail']).toBe('stale incident');
        expect(payload['incidentId']).toBe('7');
        expect(document.headers?.['Content-Type']).toBe('application/problem+json');
        expect(document.headers?.['Cache-Control']).toBe('no-store');
        expect(document.headers?.['Vary']).toBe('Accept');
    });

    test('caller headers win over the cache defaults', async () => {
        const entity = new ResponseEntity({ detail: 'no' }, ResponseStatuses.BAD_REQUEST, {
            'Cache-Control': 'max-age=30',
        });
        const document = await new ResponseEntityView().renderTo(entity, new PathRoute('/x'));

        expect(document.headers?.['Cache-Control']).toBe('max-age=30');
        expect(document.headers?.['Vary']).toBe('Accept');
    });
});
