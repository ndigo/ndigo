/**
 * `MappedHTTPInterceptor` include/exclude URL matching.
 */
import { describe, test, expect } from 'vitest';
import { HTTP } from '../src/http';
import type { InitializationAwareHTTPInterceptor } from '../src/http-types';
import { MappedHTTPInterceptor } from '../src/http-mapped-interceptor';
import { TimeoutHTTPInterceptor } from '../src/interceptors/timeout-interceptor';

class MarkedInterceptor implements InitializationAwareHTTPInterceptor {
    calls = 0;

    preInit(): boolean {
        this.calls++;
        return true;
    }
}

function clientWith(mapped: MappedHTTPInterceptor, baseURL = 'http://localhost/'): HTTP {
    return new HTTP([mapped], { baseURL }, async () => new Response('ok'));
}

describe('MappedHTTPInterceptor', () => {
    test('path-only include patterns match the resolved absolute request URL', async () => {
        const marked = new MarkedInterceptor();
        const http = clientWith(new MappedHTTPInterceptor(marked, ['/api/*']), 'http://localhost/api/');

        await http.get('users');
        expect(marked.calls).toBe(1);

        await http.get('http://localhost/other');
        expect(marked.calls).toBe(1);
    });

    test('path-only exclusions win over path-only includes for resolved URLs', async () => {
        const marked = new MarkedInterceptor();
        const mapped = new MappedHTTPInterceptor(marked, ['/api/*'], ['/api/admin/*']);
        const http = clientWith(mapped);

        await http.get('http://localhost/api/users');
        expect(marked.calls).toBe(1);
        await http.get('http://localhost/api/admin/users');
        expect(marked.calls).toBe(1);
    });

    test('absolute URL patterns still scope the interceptor to an origin', async () => {
        const marked = new MarkedInterceptor();
        const mapped = new MappedHTTPInterceptor(marked, ['https://api.example.com/api/*']);
        const http = clientWith(mapped);

        await http.get('https://api.example.com/api/users');
        expect(marked.calls).toBe(1);
        await http.get('https://other.example.com/api/users');
        expect(marked.calls).toBe(1);
    });

    test('matches() accepts both pathnames and absolute URLs', () => {
        const mapped = new MappedHTTPInterceptor(new TimeoutHTTPInterceptor(1000), ['/api/*'], ['/api/admin/*']);

        expect(mapped.matches('/api/users')).toBe(true);
        expect(mapped.matches('https://api.example.com/api/users')).toBe(true);
        expect(mapped.matches('/api/admin/users')).toBe(false);
        expect(mapped.matches('https://api.example.com/api/admin/users')).toBe(false);
    });
});
