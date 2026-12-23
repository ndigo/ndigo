/**
 * Last-resort error resolution: client problems keep their status and detail,
 * server-classified problems keep their status without the detail, and
 * anything else is a 500.
 */
// @vitest-environment node
import { describe, expect, test } from 'vitest';
import { ApplicationError } from '@ndigo/core';
import { PathRoute } from '@ndigo/router';
import { NodeLastResortErrorResolver } from '../src/last-resort-error-resolver';
import { isResponseEntity } from '../src/response-entity';

const resolve = (error: Error) =>
    new NodeLastResortErrorResolver().resolveError(new PathRoute('/incidents'), null, error);

describe('NodeLastResortErrorResolver', () => {
    test('renders a server-classified problem at its own status, without detail', () => {
        const error = new ApplicationError('upstream pool exhausted', {
            disposition: 'application',
            problemStatus: { code: 503, text: 'Service Unavailable' },
            problemType: 'urn:ndigo:upstream:unavailable',
        });

        const result = resolve(error);
        if (!isResponseEntity(result)) throw new Error('expected a response entity');

        expect(result.status.code).toBe(503);
        const body = result.body as { status?: number; type?: string; detail?: string; title?: string };
        expect(body.status).toBe(503);
        expect(body.type).toBe('urn:ndigo:upstream:unavailable');
        expect(body.title).toBe('Service Unavailable');
        // A server-side message can leak internals: never included.
        expect(body.detail).toBeUndefined();
    });

    test('renders a client problem with its detail', () => {
        const error = new ApplicationError('Cart is empty', {
            disposition: 'client',
            problemStatus: { code: 422 },
            problemType: 'urn:ndigo:cart:empty',
        });

        const result = resolve(error);
        if (!isResponseEntity(result)) throw new Error('expected a response entity');

        expect(result.status.code).toBe(422);
        expect((result.body as { detail?: string }).detail).toBe('Cart is empty');
    });

    test('collapses a plain error to 500', () => {
        const result = resolve(new Error('boom'));
        if (!isResponseEntity(result)) throw new Error('expected a response entity');

        expect(result.status.code).toBe(500);
    });
});
