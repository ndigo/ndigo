# Multipart & File Upload

Users upload files; the server needs to accept them without buffering the whole payload into memory. Ndigo streams an incoming upload straight through the parser, and a handler binds each file part to a `MultipartFile`. This guide covers the receiving side.

**Use for:** accepting file uploads with streaming, binding files to handler parameters.

**Not for:** building multipart request bodies (use [The HTTP Client](http-client.md) for that). Use object storage for large or long-lived files.

The client half — building a `multipart/form-data` body — already exists in `@ndigo/http`. This guide covers server-side acceptance.

**Audience:** Node application developers · **Prerequisites:** Guides [Building a Node API](building-a-node-api.md) and [Argument Binding](argument-binding.md) · **Reference app (monorepo only):** [apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api)

## What you'll learn

- Accept a `multipart/form-data` upload with `fileValue`.
- Bind multiple files and text fields.
- Choose buffered bytes or a temp file.
- Map size limits to 413 and sanitize filenames.
- Avoid the common streaming and cleanup pitfalls.

## 1. The contract

A `MultipartFile` (`@ndigo/platform-node`) is one part of the request. It is backed either by
an in-memory `Buffer` (small uploads) or a temp file on disk (large uploads streamed above a
threshold); both are served through the same interface, so callers never care which.

```ts
import type { MultipartFile } from '@ndigo/platform-node';

async function handle(file: MultipartFile) {
    file.name; // form field name ("avatar")
    file.originalFilename; // client-supplied filename — untrusted, never written to disk as-is
    file.contentType; // declared Content-Type, when present
    file.size; // bytes
    file.isEmpty(); // true when no bytes were received

    const bytes: Uint8Array = await file.bytes(); // buffers a temp part into memory
    const stream = file.stream(); // streaming read (Node Readable)
    await file.transferTo('/srv/uploads/avatar.png'); // copy off temp; creates parent dirs
}
```

The parsed request lives on `request.multipart` as a `MultipartContext`: `{ fields }` for text
parts and `files`, a `Map<string, MultipartFile[]>` keyed by form field name. The adapter
populates this before dispatch — you never construct it.

## 2. Accepting an upload

Binding is driven by an explicit marker, not the declared type (parameter types are erased at
runtime). Declare file parts with the `fileValue` extractor inside `@parameters`, exactly as
you would for a validated body:

```ts
import { fileValue, postMapping, parameters, requestMapping } from '@ndigo/dispatcher';
import { ResponseEntity } from '@ndigo/platform-node';
import type { MultipartFile } from '@ndigo/platform-node';

@requestMapping('/api')
export class ProfileController {
    @postMapping('/upload')
    @parameters({ file: fileValue() })
    async upload(file: MultipartFile | MultipartFile[] | null) {
        // fileValue() binds a union: one part → MultipartFile, several → MultipartFile[],
        // no part → null (the extractor default). Narrow before touching a part.
        const upload = Array.isArray(file) ? file[0] : file;
        if (upload === null || upload === undefined || upload.isEmpty()) {
            return ResponseEntity.badRequest({ error: 'no_file_uploaded' });
        }
        const dest = `/uploads/${randomBytes(8).toString('hex')}`; // never originalFilename
        await upload.transferTo(dest);
        return { size: upload.size, name: upload.originalFilename };
    }
}
```

The declared parameter type is erased at runtime and never drives binding. Treat it as
your own contract: `fileValue` binds a union, and the missing-part value is `null` (never
`undefined`) unless you declare `{ required: true }`, which turns a missing part into a 400.

The part name defaults to the **parameter name** — `fileValue` binds client field `file` here.
Pass an explicit name only when the client form field differs from the JS variable:

```ts
@parameters({ avatar: fileValue('avatar_url') }) // client field "avatar_url" → JS `avatar`
async uploadProfile(avatar: MultipartFile) { … }
```

Declare `{ required: true }` when the handler cannot proceed without the part
(`fileValue('files', { required: true })`): a missing part becomes a 400 instead of `null`,
and the generated OpenAPI request body is marked required.

## 3. Multiple files and text fields

A repeated client field name binds to an array only when sent more than once: one part
stays a single `MultipartFile`, three parts become `MultipartFile[]`. Declare the union
and normalize:

```ts
@parameters({ photos: fileValue('photos') })
async uploadGallery(bound: MultipartFile | MultipartFile[] | null) {
    // One client field "photos" sent three times → three parts; sent once → one part.
    const photos = bound === null ? [] : Array.isArray(bound) ? bound : [bound];
    const sizes = await Promise.all(photos.map(async (p) => p.size));
    return { count: photos.length, sizes };
}
```

Text fields are not files — they keep binding through the existing body resolver (`request.body`),
so a mixed form mixes `@parameters` extractors and plain body binding. There is no `@RequestPart`
JSON+file structured binding in v1; JSON parts bind via the body resolver, file parts as
`MultipartFile`.

## 4. Reading bytes: buffer vs. temp

The parser thresholds each part (`fileThreshold`, default **128 KiB**): at or below it stays in
memory; above it the remainder streams to a temp file under `tmpDir` (default `os.tmpdir`). The
handle records which and serves both access styles:

- `bytes` — read everything into memory (materializes a temp part); simplest for small uploads.
- `stream` — a Node `Readable`; use for large parts or when piping straight to an object store.
- `transferTo(dest)` — copy the part off its temp location to a caller-chosen path (creating parent
  directories). This is the recommended way to persist: it never writes `originalFilename` to disk,
  so a traversal payload can't escape the upload dir.

Temp files are cleaned up on read-completion or request close/error; there is no daemon — cleanup is
per-request.

## 5. Limits and errors

Uploads carry their own bounds (`MultipartLimits`), separate from the global body cap, so a single
upload can't exhaust memory or disk. Defaults are bounded but generous:

| Limit            | Default | Meaning                                                        |
| ---------------- | ------- | -------------------------------------------------------------- |
| `maxFileSize`    | 10 MiB  | bytes per file part                                            |
| `maxRequestSize` | 10 MiB  | combined bytes for the whole request                           |
| `maxFiles`       | 100     | number of file parts                                           |
| `maxFields`      | 100     | number of text-field parts                                     |
| `maxParts`       | 200     | total parts, fields + files                                    |
| `maxFieldSize`   | 1 MiB   | bytes per text-field part                                      |
| `fileThreshold`  | 128 KiB | at/below this, a part stays in memory; above it spills to disk |

Exceeding any limit throws a `RequestLimitError(413, …)` — the same class the body-limit path maps,
so an oversized upload returns the identical
[RFC 9457](https://www.rfc-editor.org/rfc/rfc9457.html) problem+json shape as an over-large JSON body.
A malformed boundary (or a non-multipart body reaching the parser) rejects with 400. The adapter
bypasses `#readBody` for multipart, so the global `maxBodyBytes` cap never applies to uploads.

Override any limit through the `server.multipart.*` configuration properties (`maxFileSize`,
`maxRequestSize`, `maxFiles`, `maxFields`, `maxParts`, `maxFieldSize`, `fileThreshold`).
`MultipartLimitsConfig` declares the keys; pass it to
`inspectApplication({ configurationClasses: [MultipartLimitsConfig] })` to list them in the
`ndigo inspect` manifest.

## 6. Filename safety

busboy passes the client-supplied `filename` through verbatim, so treat it as untrusted. Ndigo
sanitizes at the edge: any name containing a path separator (`/` or `\`), a bare `.` / `..` segment,
or a NUL byte is rejected **before any temp file is created**. The demo controller persists under a
random filename and echoes only the reported `originalFilename` — never resolving it to disk.

Virus scanning, content allow-listing, and storage backend (local vs. S3/GCS) are out of contract:
the contract exposes bytes/stream so a caller pipes to their store unchanged. Writing
`originalFilename` yourself is the documented residual risk.

## 7. Pitfalls

- **Don't write `originalFilename` to disk.** It's untrusted; use `transferTo` to a path you control,
  or rename under a random name (as the demo does). Path traversal lives in the filename.
- **`bytes` materializes temp parts into memory.** For large uploads prefer `stream` /
  `transferTo`; reserve `bytes` for small parts already in memory.
- **`fileValue` binds a union, and a missing part is `null`.** One part → `MultipartFile`,
  several → `MultipartFile[]`, none → `null` (never `undefined`). An `undefined`-only guard lets
  `null` through and a later `file.contentType` throws a 500; normalize
  (`Array.isArray(file) ? file : [file]`) after a null check, or declare `{ required: true }`
  for an automatic 400. Guard with `isEmpty` when an empty (but present) part should be
  rejected explicitly.
- **The global body cap doesn't govern uploads.** Multipart parses before `#readBody`; tune the upload
  caps (`maxFileSize` / `maxRequestSize`) separately so one knob doesn't masquerade as both.

Reference: [apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api) (`POST /api/upload` demo gate in `upload-controller.ts`, round-trip +
empty-file spec in `upload.spec.ts`).

## See also

- [Argument Binding](argument-binding.md) — the extractor pipeline
- [Static Files](static-files.md) — serving the uploaded result
- [`@ndigo/platform-node`](../../packages/ndigo-platform-node/README.md) — the multipart parser
- [RFC 7578 — Returning Values from Forms: multipart/form-data](https://www.rfc-editor.org/rfc/rfc7578.html) — the upload media type
