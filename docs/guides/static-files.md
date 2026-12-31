# Static Files

Most apps serve something from disk: images, downloads, a built SPA, or generated reports. Ndigo gives you the HTTP behavior a browser cache or CDN expects — ETags, conditional GET, range requests, cache headers, precompressed variants, and SPA history fallback — without a separate web server.

**Use for:** files that exist at build or deploy time — assets, downloads, prebuilt frontends.

**Not for:** user uploads or per-request generated content; use a route handler ([Building a Node API](building-a-node-api.md), [Multipart & File Upload](multipart-and-file-upload.md)) or object storage for those. For generated feeds/pages that still need ETag/304 caching, use `conditionalGet` from `@ndigo/view` — see [Views & Content Negotiation](views-and-content-negotiation.md#conditional-get-for-dynamic-views) §4.

`@ndigo/platform-node` exposes this through `StaticResourceHandler`, with a ready-made `/static/{*file}` controller (`StaticController`), a `StaticFileView` for any route, and the lower-level `StaticResourceResolver` for classification without HTTP.

**Audience:** Node application developers · **Prerequisites:** [Building a Node API](building-a-node-api.md) · **Reference app (monorepo only):** [apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api), [apps/12-ndigo-petclinic](https://github.com/ndigo/ndigo/tree/main/apps/12-ndigo-petclinic)

## What you'll learn

- Mount the static controller and choose a root.
- Serve ETag/conditional GET and single-range requests.
- Use precompressed variants, MIME overrides, and cache headers.
- Enable SPA history fallback and directory control.
- Apply the containment, path-status, and method-safety rules.

## 1. Mount the controller

`StaticController` maps `GET`/`HEAD` on `/static/{*file}` — a greedy route
segment, so nested paths (`/static/assets/logo.png`) and every file beneath
the root are captured:

```ts
import { resolve } from 'node:path';
import { configuration, entry } from '@ndigo/context';
import { StaticController } from '@ndigo/platform-node';

@configuration
class AppConfiguration {
    @entry()
    staticController() {
        // Base dir: explicit path > STATIC_DIR env > `${process.cwd()}/public`
        return new StaticController(resolve('public'));
    }
}
```

[apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api) registers exactly this and serves `/static/assets/logo.png`
from `./public/assets/logo.png`.

Greedy capture is raw and **undecoded**: nothing percent-decodes request
paths, so `%2e%2e`, `%20`, or `%2F` are literal filename characters — encoded
traversal cannot leave the base directory, and encoded names are only served
when an on-disk file literally contains them. See
[the traversal status matrix](#5-security-model) for exact responses.

## 2. What every response gets

| Concern        | Behavior                                                                                                                                                                                                                                              |
| :------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Methods        | `StaticController` maps `GET` and `HEAD` (HEAD is implicit on the GET mapping; Node suppresses the body). Other methods on the path → `405` with `Allow: GET`; an unhandled `OPTIONS` is dispatched for CORS preflight and ends as `404` (see below). |
| Content type   | Built-in MIME allowlist by extension (`.html`, `.htm`, `.css`, `.js`, `.mjs`, `.json`, `.png`, `.jpg`, `.jpeg`, `.gif`, `.svg`, `.ico`, `.webp`, `.woff`, `.woff2`, `.ttf`, `.txt`, `.xml`, `.pdf`, `.wasm`); unknown extensions → `403`.             |
| Sniffing       | `X-Content-Type-Options: nosniff` on every response.                                                                                                                                                                                                  |
| Cache          | `Cache-Control: public, max-age=3600` by default (`null` omits the header).                                                                                                                                                                           |
| Validators     | Strong ETag `"<hex size>-<hex mtime>"` — per-variant (`…-br`/`…-gzip`) so encodings never collide — plus `Last-Modified`; `If-None-Match` beats `If-Modified-Since` → `304` echoing the validators.                                                   |
| Ranges         | `Accept-Ranges: bytes`; single `bytes=a-b` / `bytes=a-` / `bytes=-n` → `206` + `Content-Range`; unsatisfiable → `416` + `Content-Range: bytes */N`; malformed or multi-range → plain `200`; a stale or weak `If-Range` cancels the range.             |
| Precompressed  | `<file>.br` / `<file>.gz` twins served when `Accept-Encoding` negotiates (q-values, ties prefer `br`); text-ish types always send `Vary: Accept-Encoding`, even when the original is served. Image/font/binary types never negotiate.                 |
| Body streaming | Files stream from disk with stat-derived `Content-Length`; conditional GETs and HEAD are answered from metadata alone — the file is never opened.                                                                                                     |

**Methods, `OPTIONS`, and errors.** `StaticController` declares a `GET`
mapping (which also serves `HEAD`), so `POST`/`PUT`/etc. on a matching path are
rejected by the dispatcher with `405 Method Not Allowed` and `Allow: GET`.
`OPTIONS` is
exempt from that dispatcher rejection because it carries CORS preflights: the
request is dispatched, a registered preflight interceptor (such as
`CORSInterceptor`) may answer `204` with the CORS headers, and if nothing
finalizes it the server returns `404` problem+json. Calling
`StaticResourceHandler.handle()` directly (or `StaticFileView.render()`) skips
dispatcher routing and returns `405` for _any_ non-`GET`/`HEAD` method,
including `OPTIONS`.

**MIME allowlist and overrides.** Only the built-in extensions above are
served by default; everything else — including `.map`, `.md`, and
`.webmanifest` — answers `403`. Opt in or override types with
`mimeTypes` on `StaticHandlerInit` (also accepted by `StaticFileView`), for
example:

```ts
import { MediaTypes } from '@ndigo/core';
import { StaticController } from '@ndigo/platform-node';

new StaticController(resolve('dist'), {
    mimeTypes: {
        '.map': MediaTypes.APPLICATION_JSON,
        '.webmanifest': 'application/manifest+json',
        // Keys are case-insensitive; a leading dot is optional.
        '.md': 'text/markdown;charset=utf-8',
    },
});
```

Source maps expose your source, so either disable them in the build (`drop
*.map` from the deployed directory) or opt in explicitly with
`mimeTypes['.map']`. Precompressed twins are negotiated only for the built-in
compressible set (`.html`, `.htm`, `.css`, `.js`, `.mjs`, `.json`, `.svg`,
`.xml`, `.txt`).

`If-Range` follows RFC 7233 §3.2: a range is honored only when the validator
is still current. Entity-tags use strong comparison — a weak `W/"..."` value is
ignored and returns the full `200`. With an HTTP-date, the representation must
not have been modified since that date (`mtime <= date`); a date older than the
file means the client's partial copy is stale, so the server returns the full
`200` instead of a misaligned `206`.

**SPA fallback.** `spaFallback` rewrites a missing file on an HTML-accepting
`GET`/`HEAD` to the base index and adds `Accept` to `Vary`. The gate is the
`Accept` header: no `Accept` or `*/*` counts as HTML-accepting, while
`application/json` does not. To avoid returning HTML for missing assets,
extension-bearing paths (e.g. `/help/missing.js`, detected from the final path
segment) keep their `404` by default; pass
`spaFallback: { includeFileExtensions: true }` if your client routes use dots.

ETags and `If-None-Match` handling in this table are for files on disk. For
per-request generated representations (Atom feeds, JSON endpoints), use
`conditionalGet` from `@ndigo/view`: it derives a strong ETag from the body and
returns a bodyless `304` on a weak `If-None-Match` match — see
[Views & Content Negotiation](views-and-content-negotiation.md#conditional-get-for-dynamic-views)
§4. The Node response writer suppresses bodies for `304`, `204`, `1xx`, and
`HEAD` for both paths.

Failures keep the framework's problem+json contract: `403` (containment
escape, unknown extension, size cap), `404` (missing file), `405` (method),
`416` (unsatisfiable range), `500` (unexpected filesystem error — classified,
never leaked).

### Precompressed twins at build time

The handler serves an existing `<file>.br` or `<file>.gz` twin; it never
compresses on request. Generate twins after the app build (for example after
`vite build`) and remove stale ones. With fixed filenames (`app.js`), a twin
left over from an earlier build would keep serving old bytes because the
handler stats and validates the twin itself (its own size/mtime ETag and
`Last-Modified`), so regenerate both twins for every source on each build.

```js
// scripts/precompress.mjs — run after the app build
import { readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

const root = 'dist';
const compressible = new Set(['.html', '.htm', '.css', '.js', '.mjs', '.json', '.svg', '.xml', '.txt']);
const twinPattern = /\.(?:br|gz)$/u;

async function* walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) yield* walk(path);
        else if (entry.isFile()) yield path;
    }
}

const all = [];
for await (const file of walk(root)) all.push(file);
const sources = all.filter((file) => !twinPattern.test(file) && compressible.has(extname(file)));
const expected = new Set(sources.flatMap((file) => [`${file}.br`, `${file}.gz`]));

for (const file of all) {
    if (twinPattern.test(file) && !expected.has(file)) await rm(file, { force: true });
}
for (const file of sources) {
    const bytes = await readFile(file);
    await writeFile(
        `${file}.br`,
        brotliCompressSync(bytes, {
            params: { [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY },
        })
    );
    await writeFile(`${file}.gz`, gzipSync(bytes, { level: constants.Z_BEST_COMPRESSION }));
}
```

The compressible set must stay in sync with the server's built-in list above
(`.map` is not compressed unless you add it to both). Twin files are served
with `Content-Encoding`, `Vary: Accept-Encoding`, and the variant's own ETag
(`…-br` / `…-gzip`) so a gzip cache entry never collides with the original;
run the script before publishing/deploying the directory so a partially
written twin is never visible to the handler.

## 3. Options

```ts
new StaticController(resolve('dist'), {
    cacheControl: 'public, max-age=31536000, immutable',
    indexNames: ['index.html'],
    listDirectories: false,
    spaFallback: true,
    maxFileSizeBytes: 8 * 1024 * 1024,
    mimeTypes: { '.map': 'application/json' },
});
```

| Option             | Default                  | Semantics                                                                                                                                                                              |
| :----------------- | :----------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cacheControl`     | `'public, max-age=3600'` | `null` omits the header entirely.                                                                                                                                                      |
| `indexNames`       | `['index.html']`         | Directory requests try each name in order; each candidate is re-verified by containment.                                                                                               |
| `listDirectories`  | `false`                  | No index match → generated HTML listing: names HTML-escaped, relative hrefs, parent link only below the root.                                                                          |
| `spaFallback`      | `false`                  | A 404 file miss on an HTML-accepting `GET`/`HEAD` serves the base index and extends `Vary` with `Accept`. Extension-bearing paths stay `404` unless `{ includeFileExtensions: true }`. |
| `maxFileSizeBytes` | `0` (unlimited)          | Rejected at stat time, before the file is opened; oversized → `403`.                                                                                                                   |
| `serveDotfiles`    | `false`                  | Any path segment starting with `.` → `403`; `.well-known` is always exempt.                                                                                                            |
| `mimeTypes`        | built-in allowlist       | Per-extension overrides/additions; keys are case-insensitive with optional leading dot.                                                                                                |

## 4. The view variant and custom mounts

When the path is not under `/static/` — or file selection should take part in
view resolution — use `StaticFileView`. By default the file is `route.path`
relative to the base directory. Set `mountPath` when the files live in an
arbitrary directory mounted under a URL prefix:

```ts
import { getMapping, ModelAndView } from '@ndigo/dispatcher';
import { resolve } from 'node:path';
import { StaticFileView } from '@ndigo/platform-node';

@getMapping('/downloads/{*file}')
downloads() {
    // GET /downloads/report.pdf → <downloads>/report.pdf
    return new ModelAndView(
        new StaticFileView(resolve('downloads'), { mountPath: '/downloads' })
    );
}
```

`mountPath` strips the matching URL prefix (at a segment boundary) before
resolution; the original `route.path` is kept for problem documents, so a
failed request reports `instance: "/downloads/blocked.exe"` rather than the
stripped file name. Without `mountPath`, the whole request path resolves under
the base directory (for example `@getMapping('/assets/{*file}')` with a base
that already contains `assets/`).

`StaticFileView.render` writes the Node response directly, so its `target`
argument is optional and unused: `await view.render(null, route)` works in
direct tests or controllers. A controller can also call the handler directly
when it wants to bind the file name itself:

```ts
import { getMapping, parameters, pathVariable, routeValue } from '@ndigo/dispatcher';
import type { Route } from '@ndigo/router';
import { resolve } from 'node:path';
import { StaticResourceHandler } from '@ndigo/platform-node';

const handler = new StaticResourceHandler(resolve('downloads'));

@getMapping('/downloads/{*file}')
@parameters({ file: pathVariable('file'), route: routeValue() })
async downloads(file: string | undefined, route: Route) {
    await handler.handle(route, file ?? '');
}
```

Use the dispatcher's real route when calling the handler; constructing a
synthetic route with a rewritten `path` makes problem documents report the
rewritten path as `instance`.

`StaticResourceResolver` is the same resolution without the HTTP half:
`resolve(requestPath, options)` returns a classified result
(`ok`/`forbidden`/`not-found`/`internal-error`) carrying MIME type, validators,
encoding, and the absolute file path, never throws for expected failures, and
never reads payload bytes. `negotiateEncoding` and `statusForKind` are
exported for tools that need the pieces separately.

## 5. Security model

- **Containment:** the base directory is canonicalized (`realpath`); every
  candidate and its resolved symlink target must stay under `base + separator`,
  otherwise `403`.
- **Undecoded paths:** request paths are never percent-decoded — `%2F` can
  never become `/`.
- **Allowlist:** only known extensions (built-in plus `mimeTypes` overrides)
  are served; unknown → `403`.
- **No sniffing:** `nosniff` on every response.
- **Streaming:** resolution never buffers payloads; responses stream, and
  conditional GETs/HEAD read `stat` metadata only.
- **Size cap:** optional and enforced before any open.

### Path and traversal status matrix

| Request path                                             | Status | Why                                                                                                                      |
| :------------------------------------------------------- | :----- | :----------------------------------------------------------------------------------------------------------------------- |
| `/assets/%2e%2e/%2e%2e/secret.txt`                       | `404`  | Paths stay undecoded; `%2e%2e` is a literal directory name that does not exist.                                          |
| `/assets/%2e%2e%2fsecret.txt`                            | `404`  | One literal segment `%2e%2e%2fsecret.txt`; it does not begin with `.` and is not on disk.                                |
| `/assets/..%2fsecret.txt`                                | `403`  | `..%2fsecret.txt` is a single segment beginning with `.` that is not exactly `..`, so the dotfile policy refuses it.     |
| raw `/assets/../secret.txt` reaching the resolver        | `403`  | Literal `..` is resolved and fails base containment.                                                                     |
| literal `/downloads/../package.json` through the adapter | `404`  | WHATWG URL normalization collapses dot segments before routing to `/package.json`, which does not match the mount route. |
| symlink inside the root pointing outside it              | `403`  | The real path fails containment.                                                                                         |
| `/.env` or any dotfile segment (default policy)          | `403`  | Dotfile policy (`serveDotfiles: false`); `.well-known` is exempt.                                                        |
| path with an unknown extension                           | `403`  | MIME allowlist; opt in with `mimeTypes`.                                                                                 |

## See also

- Package: `@ndigo/platform-node` README — `StaticController`,
  `StaticFileView`, `StaticResourceHandler`, `StaticResourceResolver`.
- Guides: [Building a Node API](building-a-node-api.md) (the server
  that mounts it), [Multipart & File Upload](multipart-and-file-upload.md)
  (the upload counterpart), [Views & Content Negotiation](views-and-content-negotiation.md)
  (the `conditionalGet` helper for dynamic views).
