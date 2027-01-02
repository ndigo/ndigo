/**
 */
import { describe, test, expect } from 'vitest';
import { ResponseError, isAbortError, isTransportError } from '../src/response-error';

describe('ResponseError', () => {
    test('it should create empty response errors', async () => {
        const response = new ResponseError();
        expect(response).toHaveProperty('message', 'Invalid response');
        expect(response.body).toBeInstanceOf(ReadableStream);
        expect(response).toHaveProperty('bodyUsed', false);
        expect(response.headers).toBeDefined();
        expect(response).toHaveProperty('ok', false);
        expect(response).toHaveProperty('redirected', false);
        expect(response).toHaveProperty('status', 418);
        expect(response).toHaveProperty('statusText', "I'm a teapot");
        // trailer property may or may not exist, skip checking it
        expect(response).toHaveProperty('type', 'error');
        expect(response).toHaveProperty('url', '');
        expect(response.clone()).toBeInstanceOf(ResponseError);
        expect((await response.arrayBuffer()).byteLength).toBe(0);
        expect((await response.blob()).size).toBe(0);
        expect(await response.text()).toBe('');
        expect(Object.prototype.toString.call(response)).toBe('[object ResponseError]');
    });

    test('a ResponseError without a response is a transport failure, not a real 418', () => {
        const transport = new ResponseError(undefined, new Error('ECONNREFUSED'));
        expect(transport.transport).toBe(true);
        expect(transport.status).toBe(418); // placeholder only
        expect(transport.cause).toBeInstanceOf(Error);
        expect(isTransportError(transport)).toBe(true);

        const answered = new ResponseError(new Response('', { status: 418 }), 'real teapot');
        expect(answered.transport).toBe(false);
        expect(answered.aborted).toBe(false);
        expect(answered.status).toBe(418); // the server's own status
        expect(isTransportError(answered)).toBe(false);
        expect(isTransportError(new Error('plain'))).toBe(false);
    });

    test('classifies caller aborts distinctly from transport failures', () => {
        const abort = new ResponseError(undefined, new DOMException('caller cancelled', 'AbortError'));
        expect(abort.aborted).toBe(true);
        expect(isAbortError(abort)).toBe(true);
        expect(isTransportError(abort)).toBe(false);

        const explicit = new ResponseError(undefined, new Error('custom reason'), { aborted: true });
        expect(explicit.aborted).toBe(true);
        expect(isAbortError(explicit)).toBe(true);

        const timeout = new ResponseError(new Response('', { status: 408, statusText: 'Request Timeout' }), 'timeout');
        expect(timeout.aborted).toBe(false);
        expect(isAbortError(timeout)).toBe(false);
        expect(isAbortError(new Error('plain'))).toBe(false);
    });

    test('formData() reads through the cached buffer after another read (HTT-REV-016)', async () => {
        const boundary = '----ndigoFormDataProbe';
        const body = [
            `--${boundary}`,
            'Content-Disposition: form-data; name="field"',
            '',
            'value',
            `--${boundary}--`,
            '',
        ].join('\r\n');
        const response = new Response(body, {
            headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
        });
        const error = new ResponseError(response, 'bad form');

        // First read caches the body buffer...
        expect(await error.text()).toContain('value');

        // ...so formData() still works instead of throwing on a consumed body.
        const form = await error.formData();
        expect(form.get('field')).toBe('value');
    });
});
