/**
 */
// @vitest-environment node
import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { mkdtemp, mkdir, writeFile, symlink, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StaticResourceResolver, statusForKind, negotiateEncoding } from '../src/static-resource-resolver';

/**
 * Security behavior of the shared static-resource resolver: parent
 * traversal, sibling-prefix, encoded traversal, absolute paths, escaping
 * symlinks, unknown extensions, and byte-for-byte binary round-trip.
 * Wave 2 additions: strong ETag metadata, precompressed variant negotiation
 *, and directory index/listing modes.
 */

let root: string;
let secretDir: string;
const JS_BODY = 'console.log("hello");\n';
const JS_GZ = Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0xaa, 0xbb, 0xcc, 0xdd, 0x00, 0x03, 0x73, 0x73, 0x96]);
const JS_BR = Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x04, 0x00, 0x00, 0x00, 0x00]);

beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'ndigo-static-'));
    secretDir = await mkdtemp(join(tmpdir(), 'ndigo-secret-'));
    await mkdir(join(root, 'assets'));
    await writeFile(join(root, 'assets', 'index.html'), '<h1>hello</h1>');
    await writeFile(join(root, 'assets', 'style.css'), 'body { color: red; }');
    await writeFile(
        join(root, 'pixel.png'),
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe])
    );
    await writeFile(join(secretDir, 'secret.txt'), 'TOP SECRET');
    // An escaping symlink inside the served tree.
    await symlink(join(secretDir, 'secret.txt'), join(root, 'assets', 'escape.lnk'));
    // A benign symlink that stays inside the base (must still resolve).
    await symlink(join(root, 'assets', 'index.html'), join(root, 'assets', 'alias.html'));
    // Precompressed variant twins — real gzip/br magic so encodings are
    // distinguishable, bodies arbitrary (the resolver never decompresses).
    await writeFile(join(root, 'app.js'), JS_BODY);
    await writeFile(join(root, 'app.js.gz'), JS_GZ);
    await writeFile(join(root, 'app.js.br'), JS_BR);
    // Compressed-twin for a non-compressible type — must be ignored.
    await writeFile(join(root, 'pixel.png.gz'), JS_GZ);
    // Precompressed twins that symlink outside the root must be refused,
    // never served (PLN-F1) — mirrors the escape.lnk case.
    await writeFile(join(root, 'data.txt'), 'plain text data');
    await writeFile(join(secretDir, 'variant-secret.txt'), 'VARIANT SECRET');
    await symlink(join(secretDir, 'variant-secret.txt'), join(root, 'data.txt.br'));
    await symlink(join(secretDir, 'variant-secret.txt'), join(root, 'data.txt.gz'));
    // Directory fixtures for index/listing.
    await mkdir(join(root, 'docs'));
    await writeFile(join(root, 'docs', 'a.txt'), 'alpha');
    await writeFile(join(root, 'docs', '<b>&"quote".txt'), 'escaped');
    // Dotfile-policy fixtures (PLN-F9).
    await writeFile(join(root, '.env.json'), '{"secret":"hunter2"}');
    await mkdir(join(root, 'assets', '.vite'));
    await writeFile(join(root, 'assets', '.vite', 'manifest.json'), '{"chunks":["secret.ts"]}');
    await mkdir(join(root, '.well-known'));
    await writeFile(join(root, '.well-known', 'jwks.json'), '{"keys":[]}');
});

afterAll(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(secretDir, { recursive: true, force: true });
});

const makeResolver = (): StaticResourceResolver => new StaticResourceResolver(root);

describe('StaticResourceResolver containment', () => {
    test('serves a file inside the base with correct MIME', async () => {
        const result = await makeResolver().resolve('/assets/index.html');
        expect(result.kind).toBe('ok');
        // File-backed results carry a path to stream, never buffered bytes.
        expect(result.path).toBe(join(root, 'assets', 'index.html'));
        expect(result.data).toBeUndefined();
        expect((await readFile(result.path ?? '')).toString('utf-8')).toBe('<h1>hello</h1>');
        expect(result.contentType).toBe('text/html;charset=utf-8');
    });

    test('rejects parent traversal (`../`)', async () => {
        const result = await makeResolver().resolve('/assets/../../../etc/passwd');
        expect(['forbidden', 'not-found']).toContain(result.kind);
        expect(result.kind).not.toBe('ok');
    });

    test('rejects sibling-prefix escapes (e.g. a directory named `root-evil`)', async () => {
        // Construct a sibling directory whose name shares the base prefix.
        const sibling = `${root}-evil`;
        await mkdir(sibling, { recursive: true });
        try {
            await writeFile(join(sibling, 'leak.txt'), 'leaked');
            const result = await makeResolver().resolve(`/../${sibling.split('/').pop()}/leak.txt`);
            expect(result.kind).not.toBe('ok');
        } finally {
            await rm(sibling, { recursive: true, force: true });
        }
    });

    test('percent-encoded traversal is inert — no decode step runs (raw, undecoded path semantics)', async () => {
        // The pipeline never percent-decodes request paths (TST-3): `%2e%2e`
        // is a literal directory name that does not exist on disk, so the
        // lookup is a clean not-found — never a decoded `..` traversal.
        const result = await makeResolver().resolve('/assets/%2e%2e/%2e%2e/secret.txt');
        expect(result.kind).toBe('not-found');
        expect(result.data).toBeUndefined();
    });

    test('rejects absolute-path injection (never resolves outside the base)', async () => {
        const result = await makeResolver().resolve(join(secretDir, 'secret.txt'));
        expect(result.kind).not.toBe('ok');
        expect(result.data).toBeUndefined();
    });

    test('rejects an escaping symlink', async () => {
        const result = await makeResolver().resolve('/assets/escape.lnk');
        expect(['forbidden', 'not-found']).toContain(result.kind);
        expect(result.kind).not.toBe('ok');
    });

    test('follows a benign symlink that stays inside the base', async () => {
        const result = await makeResolver().resolve('/assets/alias.html');
        expect(result.kind).toBe('ok');
        expect((await readFile(result.path ?? '')).toString('utf-8')).toBe('<h1>hello</h1>');
    });

    test('returns 404-kind for missing files', async () => {
        const result = await makeResolver().resolve('/assets/nope.html');
        expect(result.kind).toBe('not-found');
        expect(statusForKind(result.kind)).toBe(404);
    });

    test('forbidden kind maps to 403', () => {
        expect(statusForKind('forbidden')).toBe(403);
    });
});

describe('StaticResourceResolver dotfile policy (PLN-F9)', () => {
    test('refuses a dotfile even when its extension is allowlisted (default)', async () => {
        const result = await makeResolver().resolve('.env.json');
        expect(result.kind).toBe('forbidden');
        expect(statusForKind(result.kind)).toBe(403);
    });

    test('refuses a dotfile directory segment anywhere in the path', async () => {
        const result = await makeResolver().resolve('assets/.vite/manifest.json');
        expect(result.kind).toBe('forbidden');
    });

    test('serveDotfiles: true opts in to serving dotfiles', async () => {
        const result = await makeResolver().resolve('.env.json', { serveDotfiles: true });
        expect(result.kind).toBe('ok');
        expect((await readFile(result.path ?? '')).toString('utf-8')).toBe('{"secret":"hunter2"}');
    });

    test('the .well-known namespace is exempt from the default policy', async () => {
        const result = await makeResolver().resolve('.well-known/jwks.json');
        expect(result.kind).toBe('ok');
        expect(result.contentType).toBe('application/json');
    });

    test('a plain file is unaffected', async () => {
        expect((await makeResolver().resolve('assets/style.css')).kind).toBe('ok');
    });
});

describe('StaticResourceResolver binary safety', () => {
    test('round-trips PNG bytes byte-for-byte', async () => {
        const result = await makeResolver().resolve('/pixel.png');
        expect(result.kind).toBe('ok');
        expect(result.contentType).toBe('image/png');
        const bytes = await readFile(result.path ?? '');
        expect([...bytes]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe]);
    });

    test('denies extensions outside the MIME allowlist', async () => {
        await writeFile(join(root, 'run.sh'), '#!/bin/sh\n');
        const result = await makeResolver().resolve('/run.sh');
        expect(result.kind).toBe('forbidden');
    });

    test('mimeTypes overrides extend the allowlist and override built-ins', async () => {
        await writeFile(join(root, 'app.js.map'), '{"version":3}');
        expect((await makeResolver().resolve('/app.js.map')).kind).toBe('forbidden');

        const mapped = await makeResolver().resolve('/app.js.map', { mimeTypes: { '.map': 'application/json' } });
        expect(mapped.kind).toBe('ok');
        expect(mapped.contentType).toBe('application/json');

        const overridden = await makeResolver().resolve('/app.js', {
            mimeTypes: { JS: 'text/plain;charset=utf-8' },
        });
        expect(overridden.kind).toBe('ok');
        expect(overridden.contentType).toBe('text/plain;charset=utf-8');
    });

    test('denies directory listing attempts', async () => {
        const result = await makeResolver().resolve('/assets');
        expect(result.kind).toBe('not-found');
    });
});

describe('StaticResourceResolver metadata + variants (D-2/D-3)', () => {
    test('serves files with size, mtime and a strong ETag', async () => {
        const result = await makeResolver().resolve('/app.js');
        expect(result.kind).toBe('ok');
        expect(result.size).toBe(Buffer.byteLength(JS_BODY));
        expect(result.mtimeMs).toBeGreaterThan(0);
        expect(result.etag).toMatch(/^"[0-9a-f]+-[0-9a-f]+"$/);
    });

    test('negotiates a .gz variant via Accept-Encoding and marks it encoded', async () => {
        const result = await makeResolver().resolve('/app.js', { acceptEncoding: 'gzip' });
        expect(result.kind).toBe('ok');
        expect(result.encoding).toBe('gzip');
        expect(result.path).toBe(join(root, 'app.js.gz'));
        expect(result.data).toBeUndefined();
        expect(await readFile(result.path ?? '')).toEqual(JS_GZ);
        expect(result.size).toBe(JS_GZ.length);
        expect(result.etag).toMatch(/-gzip"$/);
    });

    test('serves the .br variant and prefers it over gzip on ties', async () => {
        const result = await makeResolver().resolve('/app.js', { acceptEncoding: 'br, gzip' });
        expect(result.encoding).toBe('br');
        expect(result.path).toBe(join(root, 'app.js.br'));
        expect(await readFile(result.path ?? '')).toEqual(JS_BR);
    });

    test('honors q-values: gzip wins when br is excluded', async () => {
        const result = await makeResolver().resolve('/app.js', { acceptEncoding: 'br;q=0, gzip;q=1' });
        expect(result.encoding).toBe('gzip');
    });

    test('no Accept-Encoding serves the original', async () => {
        const result = await makeResolver().resolve('/app.js');
        expect(result.encoding).toBeUndefined();
        expect(result.path).toBe(join(root, 'app.js'));
        expect((await readFile(result.path ?? '')).toString('utf-8')).toBe(JS_BODY);
    });

    test('originals mark compressible types variant-aware (Vary driver)', async () => {
        expect((await makeResolver().resolve('/app.js')).variantAware).toBe(true);
        expect((await makeResolver().resolve('/assets/style.css')).variantAware).toBe(true);
    });

    test('non-compressible types ignore twin files entirely', async () => {
        const result = await makeResolver().resolve('/pixel.png', { acceptEncoding: 'gzip' });
        expect(result.encoding).toBeUndefined();
        expect(result.contentType).toBe('image/png');
    });

    test('refuses a .br variant whose symlink escapes the root (PLN-F1)', async () => {
        const result = await makeResolver().resolve('/data.txt', { acceptEncoding: 'br' });
        expect(result.kind).toBe('forbidden');
        expect(result.path).toBeUndefined();
    });

    test('refuses a .gz variant whose symlink escapes the root (PLN-F1)', async () => {
        const result = await makeResolver().resolve('/data.txt', { acceptEncoding: 'gzip' });
        expect(result.kind).toBe('forbidden');
        expect(result.path).toBeUndefined();
    });

    test('missing variant falls back to the original', async () => {
        const result = await makeResolver().resolve('/assets/style.css', { acceptEncoding: 'gzip' });
        expect(result.encoding).toBeUndefined();
        expect((await readFile(result.path ?? '')).toString('utf-8')).toBe('body { color: red; }');
    });

    test('negotiateEncoding parses q-values and identity', () => {
        expect(negotiateEncoding(undefined)).toBeNull();
        expect(negotiateEncoding('gzip')).toBe('gzip');
        expect(negotiateEncoding('br, gzip')).toBe('br');
        expect(negotiateEncoding('gzip;q=1, br;q=0.5')).toBe('gzip');
        expect(negotiateEncoding('gzip;q=0')).toBeNull();
        expect(negotiateEncoding('identity')).toBeNull();
        expect(negotiateEncoding('*')).toBe('br');
    });
});

describe('StaticResourceResolver directory modes (D-7)', () => {
    test('without options a directory stays not-found', async () => {
        expect((await makeResolver().resolve('/docs')).kind).toBe('not-found');
    });

    test('indexNames resolve a directory through its index file', async () => {
        const result = await makeResolver().resolve('/docs', { indexNames: ['index.html', 'a.txt'] });
        expect(result.kind).toBe('ok');
        expect((await readFile(result.path ?? '')).toString('utf-8')).toBe('alpha');
        expect(result.contentType).toBe('text/plain;charset=utf-8');
    });

    test('maxFileSizeBytes rejects oversized files at stat time; 0 = unlimited', async () => {
        // The cap applies to originals and precompressed variants alike and
        // is enforced without reading payload bytes.
        expect((await makeResolver().resolve('/app.js', { maxFileSizeBytes: 3 })).kind).toBe('forbidden');
        expect((await makeResolver().resolve('/app.js', { acceptEncoding: 'gzip', maxFileSizeBytes: 3 })).kind).toBe(
            'forbidden'
        );
        const allowed = await makeResolver().resolve('/app.js', { maxFileSizeBytes: 100 });
        expect(allowed.kind).toBe('ok');
        expect(allowed.path).toBe(join(root, 'app.js'));
        expect((await makeResolver().resolve('/app.js')).kind).toBe('ok');
    });

    test('no matching index and no listing option → not-found', async () => {
        const result = await makeResolver().resolve('/docs', { indexNames: ['index.html'] });
        expect(result.kind).toBe('not-found');
    });

    test('listDirectories renders an escaped, relative-href listing', async () => {
        const result = await makeResolver().resolve('/docs', { listDirectories: true });
        expect(result.kind).toBe('ok');
        const html = result.data?.toString('utf-8') ?? '';
        expect(result.contentType).toBe('text/html;charset=utf-8');
        // Entries link relatively and are HTML-escaped.
        expect(html).toContain('<a href="a.txt">a.txt</a>');
        expect(html).toContain('<a href="&lt;b&gt;&amp;&quot;quote&quot;.txt">');
        expect(html).not.toContain('<b>');
        // Parent link, but only off the root.
        expect(html).toContain('Parent Directory');
    });

    test('root listing has no parent entry', async () => {
        const html = (await makeResolver().resolve('/', { listDirectories: true })).data?.toString('utf-8') ?? '';
        expect(html).toContain('pixel.png');
        expect(html).not.toContain('Parent Directory');
    });

    test('listings hide dotfiles unless serveDotfiles is set', async () => {
        const hidden = (await makeResolver().resolve('/', { listDirectories: true })).data?.toString('utf-8') ?? '';
        expect(hidden).not.toContain('.env.json');

        const shown =
            (await makeResolver().resolve('/', { listDirectories: true, serveDotfiles: true })).data?.toString(
                'utf-8'
            ) ?? '';
        expect(shown).toContain('.env.json');
    });

    test('an extensionless file is not served with a guessed type', async () => {
        await writeFile(join(root, 'LICENSE'), 'license text');
        expect((await makeResolver().resolve('/LICENSE')).kind).toBe('forbidden');
    });

    test('listings carry no validators (generated payloads)', async () => {
        const result = await makeResolver().resolve('/docs', { listDirectories: true });
        expect(result.etag).toBeUndefined();
        expect(result.mtimeMs).toBeUndefined();
    });
});

describe('StaticResourceResolver realpath cache', () => {
    test('sees metadata changes after a file is replaced', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'ndigo-static-cache-'));
        try {
            const file = join(dir, 'changing.txt');
            await writeFile(file, 'first');
            const resolver = new StaticResourceResolver(dir);
            const first = await resolver.resolve('changing.txt');
            await writeFile(file, 'a much longer second version');
            const second = await resolver.resolve('changing.txt');
            if (first.kind !== 'ok' || second.kind !== 'ok') {
                throw new Error(`expected ok results, got ${first.kind}/${second.kind}`);
            }
            expect(second.size ?? 0).toBeGreaterThan(first.size ?? 0);
            expect(second.etag).not.toBe(first.etag);
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });

    test('never follows a retargeted symlink outside the root', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'ndigo-static-cache-'));
        const outside = await mkdtemp(join(tmpdir(), 'ndigo-static-outside-'));
        try {
            await writeFile(join(dir, 'inside.txt'), 'inside');
            await writeFile(join(outside, 'secret.txt'), 'TOP SECRET');
            const link = join(dir, 'link.txt');
            await symlink(join(dir, 'inside.txt'), link);
            const resolver = new StaticResourceResolver(dir);
            expect((await resolver.resolve('link.txt')).kind).toBe('ok');

            // Retarget the link outside the root. The canonical path may be
            // cached (serving the old in-root target until eviction), but the
            // retargeted link must never be followed outside the root.
            await rm(link);
            await symlink(join(outside, 'secret.txt'), link);
            const second = await resolver.resolve('link.txt');
            expect(second.kind === 'ok' && second.path !== undefined ? second.path.startsWith(outside) : false).toBe(
                false
            );
        } finally {
            await rm(dir, { recursive: true, force: true });
            await rm(outside, { recursive: true, force: true });
        }
    });
});
