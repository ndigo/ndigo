# Forms End-to-End

Forms are the highest-traffic integration point in most apps: a browser sends
name/value pairs, the server binds and validates them, and a failure must
re-render the form without losing input. Ndigo gives you the pieces — whole-body
binding, Zod schemas, a view model, response entities — and the reference apps
show the two canonical flows.

This guide stitches them together: server-rendered forms (PetClinic) and
browser/API forms (Conduit), plus the upload and CSRF edges.

**Use for:** server-rendered and browser forms — binding, validation, re-render, and CSRF.

**Not for:** file uploads ([Multipart & File Upload](multipart-and-file-upload.md)) or API-only payloads ([Argument Binding](argument-binding.md)).

**Audience:** Node and browser application developers · **Prerequisites:** Guides [Argument Binding](argument-binding.md), [Request Validation](request-validation.md), and [Views & Content Negotiation](views-and-content-negotiation.md) · **Reference app (monorepo only):** [apps/12-ndigo-petclinic](https://github.com/ndigo/ndigo/tree/main/apps/12-ndigo-petclinic), [apps/10-ndigo-conduit-web](https://github.com/ndigo/ndigo/tree/main/apps/10-ndigo-conduit-web)

## What you'll learn

- Bind a whole HTML form body in one parameter.
- Re-render a form with values and per-field messages on validation failure.
- Use post/redirect/get so a reload never re-posts.
- Map an API error envelope onto browser form fields.
- Wire CSRF, uploads, and FACE controls without a second binding path.

## 1. The server flow

A server-rendered form has four steps: show, bind, validate, re-render or
redirect.

```ts
@postMapping('/owners/new')
@parameters({ form: dataBinderValue('body') })
create(form: Record<string, unknown> | null) {
    const values = ownerFormValues(form ?? {});
    const parsed = ownerFormSchema.safeParse(values);
    if (!parsed.success) {
        return new ModelAndView('owners/form', {
            action: '/owners/new',
            values,
            errors: collectFieldMessages(parsed.error),
        });
    }
    const owner = this.#clinic.createOwner(parsed.data);
    return ResponseEntity.seeOther(`/owners/${owner.id}`);
}
```

- **Bind the whole body** with `dataBinderValue('body')`; HTML forms send
  `application/x-www-form-urlencoded`, and the binder nests dotted keys.
- **Read text first.** `ownerFormValues(form)` turns missing fields into empty
  strings so the schema's “required” message fires instead of Zod's “expected
  string, received undefined”.
- **Validate explicitly** with `safeParse` rather than `validatedBy`: a schema
  failure inside the binding pipeline becomes a 422 problem document, which is
  the right API answer and the wrong browser answer.
- **Re-render the same view** with the submitted values and a field → message
  map; the template resolves each message key through the request locale.
- **Redirect on success** (PRG) with `ResponseEntity.seeOther(location)` (`303`
    - `Location`; use `redirect(location, status)` for another redirect status).

### Why a form error is a 200

`ModelAndView` carries a view name and a model, not a status, so the dispatcher renders it with the default `200`. And a `ResponseEntity` with a status ≥ 400 is rendered by `ResponseEntityView` as `application/problem+json` (`@ndigo/platform-node`), never as an HTML page. A semantic `422` therefore cannot reach the browser as the re-rendered form.

Three options, in order of preference:

- **200 re-render** (this guide's flow): same URL, submitted values kept, field errors shown. Browsers and history treat it as a normal page.
- **A custom view carrying the status**: a `ProducerView` whose `renderTo` returns `{ status: 422, headers: { 'Content-Type': 'text/html' }, body }`, returned through `ModelAndView`, when the status really matters to the client.
- **A partial (FACE/htmx) response**: a fragment response can carry `422`; the client swaps it on the error status.

The JSON API keeps the 422 problem document: it has no form to re-render.

## 2. The form view model

Keep the view model small and stable:

| Key                        | Meaning                                           |
| -------------------------- | ------------------------------------------------- |
| `action`                   | Where the form posts                              |
| `values`                   | The submitted (or persisted) values to round-trip |
| `errors`                   | Field name → message key (first message wins)     |
| `headingKey` / `submitKey` | i18n keys for the title and button                |

`collectFieldMessages(zodError)` maps each issue's first path segment to its
message key. The template renders `t(errors.field.key)` under the input; a
blank `errors` object means a fresh form. The same model serves create and edit
— only `action` and the initial `values` differ.

## 3. Validation semantics

- **Use the schema as the single source.** The same `ownerFormSchema` validates
  the form, documents the fields, and can derive DTOs ([DTO & Conversion](dto-conversion.md)).
- **Messages are keys, not prose.** Store `error.owner.firstName.required` in
  the schema and resolve it in the template; the API and the form then share
  one vocabulary.
- **Validate cross-field/domain rules after parse.** An unknown pet type is a
  store lookup, not a schema shape; add `error.pet.type.unknown` to the model
  when the lookup misses.
- **Empty-but-present is not missing.** A form always sends its fields; treat
  empty strings as values and let the schema decide requiredness.
- **Blank GET-form selects submit `''`, not absence.** A `<select>` with a
  blank "Any" option sends `severity=`, and `parseQueryString` keeps empty
  values — a schema shared with the JSON route 422s on the blank enum. Wrap
  it once at the form route with `blankToAbsent(SearchSchema)`
  ([Request Validation](request-validation.md)); the schema itself stays
  shared.
- **Do not throw for user input.** A validation failure is a re-render, not a
  500; only infrastructure failures use the error chain ([Errors & Problem Details](errors-and-problem-details.md)).

### Reading the form safely

- **Absent values are `null`, not `undefined`.** The named-value extractors
  (`cookieValue`, `queryValue`, `pathVariable`, `headerValue`, …) default
  `defaultValue` to `null`. A `=== undefined` guard silently skips; check
  `== null`, pass `{ defaultValue: '' }`, or `{ required: true }` to reject
  the request instead.
- **Form-only fields trip strict schemas.** The browser sends `csrf_token` (and
  maybe a submit button's name), so a `.strict()` schema rejects the raw body;
  it also sees strings where the API type wants arrays or numbers
  (`tags: 'a,b'`). Build the candidate explicitly:

    ```ts
    const candidate = {
        title: String(body.title ?? ''),
        tags: String(body.tags ?? '')
            .split(',')
            .filter(Boolean),
    };
    const parsed = createIncidentSchema.safeParse(candidate); // csrf_token never reaches it
    ```

- **The CSRF cookie is `Secure` by default.** Browsers treat
  `http://localhost` as trustworthy and accept it there, so the default works
  for local dev; any other plain-HTTP origin drops the cookie and the token
  check fails closed. For those, pass
  `cookieOptions: 'SameSite=Lax; Path=/'` with an unprefixed `cookieName`.
  (The localhost behavior is browser-defined, not covered by a test here.)

## 4. The browser flow

A browser app posts JSON (or FACE `FormData`) to the API and maps the error
envelope back onto fields:

```ts
try {
    await api.updateArticle(slug, input);
    router.navigate(`/article/${slug}`);
} catch (error) {
    if (error instanceof ConduitAPIError) {
        renderFieldErrors(error.errors); // field → messages
        return;
    }
    throw error;
}
```

- **Keep the input state** until the request succeeds; on failure, re-render
  the form with the same values and the envelope's messages.
- **Map the envelope at the service boundary**, not in every view: the Conduit
  client turns `{ errors: { field: [...] } }` into a typed error with an
  `errors` record ([Typed Service Clients & SSE](typed-service-clients-and-sse.md)).
- **Optimistic updates need rollback.** Update the UI, keep the previous value,
  and restore it when the request fails (the Conduit favorite/follow pattern).
- **Disable double submits** while the request is in flight; a second POST is
  not idempotent just because the first one is pending.

## 5. CSRF, uploads, and FACE

- **CSRF** — cookie-authenticated form posts need the double-submit token
  ([Security Hardening](security-hardening.md)). The `X-CSRF-Token` header or `csrf_token` field must match the
  `__Host-ndigo-csrf` cookie; safe GETs mint it.
- **Uploads** — `multipart/form-data` binds through `fileValue` ([Multipart & File Upload](multipart-and-file-upload.md));
  text fields and files can share one form. Enforce the size limit before
  reading the whole file.
- **FACE controls** — a form-associated custom element participates in the
  normal `<form>` submission; the server sees ordinary name/value pairs. Do not
  add a second binding path for the component ([UI Components & Integration](component-integration.md)).
- **JSON-only mutations** — a cross-site HTML form cannot send
  `application/json`; a 415 gate is a valid CSRF defense for login, but not a
  substitute for the interceptor on form posts.

## 6. Pitfalls

- **`validatedBy` on a form body returns 422, not a re-render.** Parse
  explicitly when the response is HTML.
- **A failed validation must keep the input.** A blank form after an error is a
  UX bug and a support ticket.
- **PRG is not optional.** Returning the detail page directly means a reload
  re-posts.
- **Do not trust `Content-Type` alone.** Bind the expected source and validate;
  the parser and schema are the contract.
- **One message per field is enough for the first error.** `collectFieldMessages`
  keeps the first; render a summary separately if you need all issues.
- **The browser is not the validator.** Server-side `safeParse` is the
  boundary; client checks are convenience.

## See also

- [Argument Binding](argument-binding.md) — `dataBinderValue` and sources
- [Request Validation](request-validation.md) — schemas and 422
- [Views & Content Negotiation](views-and-content-negotiation.md) — the form view model
- [Multipart & File Upload](multipart-and-file-upload.md) — file fields
- [Accessibility](accessibility.md) — labels, errors, and focus
- [Security Hardening](security-hardening.md) — CSRF
- [apps/12-ndigo-petclinic](https://github.com/ndigo/ndigo/tree/main/apps/12-ndigo-petclinic) — the server form reference
- [apps/10-ndigo-conduit-web](https://github.com/ndigo/ndigo/tree/main/apps/10-ndigo-conduit-web) — the browser form reference
