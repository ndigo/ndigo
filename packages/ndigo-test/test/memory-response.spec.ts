/**
 * The in-memory response sink mirrors `ServerResponse.statusCode`.
 */
import { describe, expect, test } from 'vitest';
import { createMemoryResponse } from '../src/memory-response';

describe('createMemoryResponse statusCode', () => {
    test('reads the status written by writeHead', () => {
        const { response, sink } = createMemoryResponse();

        sink.writeHead(404, { 'content-type': 'application/problem+json' });

        expect(sink.statusCode).toBe(404);
        expect(response.status).toBe(404);
    });

    test('a direct assignment is the response status', () => {
        const { response, sink } = createMemoryResponse();

        sink.statusCode = 204;
        sink.end();

        expect(response.status).toBe(204);
        expect(sink.statusCode).toBe(204);
    });
});
