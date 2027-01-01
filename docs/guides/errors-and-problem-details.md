# Errors & Problem Details

Every Ndigo HTTP failure has a shape. Transport, binding, validation, auth, and
handler failures all converge on an
[RFC 9457](https://www.rfc-editor.org/rfc/rfc9457.html) `application/problem+json`
document, and the dispatcher's resolver chain decides which handler or view
turns a thrown error into that document. This guide covers the contract, the
extension points, and the places where a domain app deliberately overrides the
default envelope.

**Use for:** producing and handling RFC 9457 problem documents for HTTP failures.

**Not for:** validation schemas ([Request Validation](request-validation.md)) or auth logic ([Authentication & Sessions](authentication-and-sessions.md)).

**Audience:** Node and browser application developers · **Prerequisites:** Guides [Building a Node API](building-a-node-api.md) and [Request Validation](request-validation.md) · **Reference app (monorepo only):** [apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api), [apps/11-ndigo-conduit-api](https://github.com/ndigo/ndigo/tree/main/apps/11-ndigo-conduit-api)

## What you'll learn

- Read and produce the RFC 9457 problem document.
- Choose the right base class for a domain error.
- Register a class-wide or method-level `@errorMapping` handler.
- Add a custom `RouteErrorResolver` to the platform chain.
- Map validation issues and auth denials to the right status.
- Replace the default envelope when a protocol requires it.

## 1. The contract

A problem document has `type`, `title`, `status`, `detail`, `instance`, and the
Ndigo `errors[]` extension for field-level validation issues:

```json
{
    "type": "urn:ndigo:validation-failed",
    "title": "Unprocessable Content",
    "status": 422,
    "instance": "/api/notes",
    "errors": [{ "path": ["title"], "message": "Required" }]
}
```

The status mapping is deterministic:

| Condition                                              | Status                       |
| ------------------------------------------------------ | ---------------------------- |
| Malformed URL/body, missing or unconvertible parameter | 400                          |
| Missing/invalid credentials                            | 401 + `WWW-Authenticate`     |
| Insufficient role                                      | 403                          |
| No route or no view                                    | 404                          |
| Path exists, method not allowed                        | 405 + `Allow`                |
| Zod validation failure                                 | 422 + `errors[]`             |
| Unacceptable representation                            | 406                          |
| Anything unhandled                                     | 500 (internals never leaked) |

`ProblemTypes` in `@ndigo/http` holds the `urn:ndigo:*` slugs. They are
placeholders; replace them with real HTTPS URIs before a public release.

## 2. Error lineage

Ndigo's error vocabulary is small and deliberate:

- `ApplicationError` — an application/domain denial (the request was understood
  but refused). Extend it for your own domain errors.
- `FrameworkError` — a framework or transport failure. Extend it only for
  framework-level bypass/protocol errors.
- `IllegalStateError` — a closed/disposed/not-ready guard; extends
  `FrameworkError`.

Both bases are serializable, so the error shape survives the response boundary.
Do not throw bare `new Error` for conditions the framework or an application
handler is expected to catch: a plain error bypasses the serialization shape and
gives `catch (e instanceof ApplicationError)` handlers no seam.

When classifying a caught value rather than a specific subclass, use `isError`
from `@ndigo/util` instead of `instanceof Error`: the standard brand check also
recognises errors that crossed a realm boundary (worker, VM, child process),
where `instanceof` is false in this realm.

```ts
import { ApplicationError } from '@ndigo/core';

export class ArticleForbiddenError extends ApplicationError {
    constructor(readonly articleId: string) {
        super(`Article ${articleId} is not editable by this account`);
    }
}
```

## 3. The resolver chain

The Node platform registers an ordered chain when the app does not override
`errorResolvers`:

1. `NodeParameterBindingErrorResolver` — binding/conversion failures → 400,
   Zod failures → 422.
2. `MetadataErrorResolver` — `@errorMapping` handlers on the failing handler
   or on a registered `@errorHandler` entry.
3. `NodeLastResortErrorResolver` — anything left: an error carrying a
   `problemStatus` renders at that status (an upstream 503 keeps its 503,
   whatever its disposition; the detail is omitted for server-classified
   problems), and everything else → 500.

The first resolver that returns a `ModelAndView` wins; `null` continues the
chain. Apps can replace or prepend entries — build from
`createDefaultErrorResolvers()` (`@ndigo/platform-node`) instead of
re-declaring the list, so a later platform resolver is never missed:

```ts
import { createDefaultErrorResolvers } from '@ndigo/platform-node';

@entry()
errorResolvers() {
    return [new MyDomainErrorResolver(), ...createDefaultErrorResolvers()];
}
```

Replacing one link is a `map` away:

```ts
errorResolvers() {
    return createDefaultErrorResolvers().map((resolver) =>
        resolver instanceof MetadataErrorResolver ? new RelayMetadataErrorResolver() : resolver
    );
}
```

Order matters: a broad resolver before a specific one masks it. Keep the
binding resolver early so 400/422 semantics stay consistent.

## 4. `@errorHandler` and `@errorMapping`

A class-wide handler is an entry marked `@errorHandler`; each method declares the
error classes it owns with `@errorMapping`:

```ts
import { errorHandler, errorMapping, ModelAndView, type RouteHandlerMethod } from '@ndigo/dispatcher';
import type { Route } from '@ndigo/router';

@errorHandler
class ApiErrorHandler {
    @errorMapping(ArticleForbiddenError)
    forbidden(route: Route, error: Error, handlerMethod: RouteHandlerMethod) {
        return new ModelAndView(new ForbiddenView((error as ArticleForbiddenError).articleId));
    }
}
```

The method signature is `(route, error, handlerMethod)` and the return is a
`ModelAndView` (or `null` to continue). A mapped method may be `async` — its
promise is awaited before the result renders. A mapped method that throws is
logged and the resolution continues down the chain (the last-resort document
still answers), so a broken handler is visible in the logs instead of
silently swallowing the mapping. Matching is by error class name, consistent
with the core error contract — records cross package boundaries by shape,
never `instanceof` — so a duplicate copy of the error's package still
matches. A method-level mapping on the failing
controller is checked first, then entries marked `@errorHandler`; the most
specific error class wins.

**Registration differs by shape.** A method-level `@errorMapping` on the
failing controller needs no registration — the resolver checks the failing
handler directly. A standalone `@errorHandler` class must be registered as
an `@entry` entry (the resolver discovers handlers among context values):

```ts
@configuration
class ApiConfiguration {
    @entry()
    errorHandlers() {
        return new ApiErrorHandler();
    }
}
```

## 5. A custom resolver

For an envelope that is not problem+json, extend `AbstractRouteErrorResolver`
and return a view that writes the exact body:

```ts
import { AbstractRouteErrorResolver, ModelAndView } from '@ndigo/dispatcher';

class DomainErrorResolver extends AbstractRouteErrorResolver {
    protected _resolveError(route: Route, handler: object | null, error: Error) {
        if (!(error instanceof ArticleForbiddenError)) return null;
        return new ModelAndView(new DomainErrorView(403, error.message));
    }
}
```

`DomainErrorView` implements `ProducerView` and returns
`{ status, headers, body }`; [Views & Content Negotiation](views-and-content-negotiation.md) shows the view contract. `ModelAndView`
accepts the producer view directly — a `View`, a `ProducerView`, or a
view-name string — and the dispatcher writes a producer view's document
itself. This is the
pattern the Conduit app uses for the RealWorld `{ errors: { field: [...] } }`
envelope: the resolver translates the framework failure before the last-resort
chain sees it.

## 6. Validation and auth

Two failure families deserve their own shape:

- **Validation** — `ZodValidationError` carries `ValidationIssue[]`
  (`path`, `message`). The binding resolver answers 422 with `errors[]`. If an
  app expects a different envelope, translate the issues in the first resolver.
- **Auth** — `AuthRouteGuard` denials are `401`/`403` problem documents; a
  handler can also return a `ResponseEntity<ProblemDetails>` directly. Guard
  `401` is `urn:ndigo:unauthorized` with `WWW-Authenticate: Bearer` by default
  (`wwwAuthenticate` customizes it; `null` omits it on cookie-session routes),
  guard `403` is `urn:ndigo:forbidden`, and an in-handler rank denial can use
  `urn:ndigo:auth:forbidden`. Keep `WWW-Authenticate` on bearer 401s and
  `Allow` on 405. `InterceptorDenial.body` fields are folded into the finalized
  problem document (status, known title, and the registered `type` on 401/403
  stay framework-owned; other fields, including `detail`, ship as
  members/extension members) — use it for a guard's machine-readable payload,
  never stack traces.

A handler that wants full control over a success/failure response returns
`new ResponseEntity(body, status, headers)`. The `ResponseEntityView` rewrites
any `>= 400` entity into problem+json, so a protocol-specific envelope must be a
`ProducerView` (as above), not a `ResponseEntity`.

### Extension members

`ProblemDetails` carries an extension index signature: any member beyond the
RFC 9457 reserved five (`type`, `title`, `status`, `detail`, `instance`) plus
Ndigo's `errors` ships in the document — `incidentId`, `currentStatus`, and
friends render through both problem paths (`writeProblem` and the
`ResponseEntityView` lane), with the same `Cache-Control: no-store` and
`Vary: Accept` headers. `InterceptorDenial.body` follows the same routing:
its non-canonical fields become extension members of the finalized denial
problem document.

A **typed problem payload should be a type alias**, not an interface: the
index signature is only satisfied implicitly by object-literal types, so an
interface stops being assignable to `ProblemDetails` (see the Kanban demo's
`BoardProblem`).

## 7. Pitfalls

- **Do not leak internals in 500s.** The last-resort resolver omits the
  detail for server-classified problems and replaces the message for plain
  errors; log the error with its trace id instead.
- **Use `ApplicationError` for domain denials.** A plain `Error` skips the
  serializable shape and the catch-by-base-class seam.
- **Order resolvers from specific to broad.** A catch-all first hides every
  later resolver.
- **Do not return a `ResponseEntity` for a custom envelope.** It is rewritten
  to problem+json.
- **Keep `detail` for humans and `errors[]` for machines.** Do not encode
  field paths in `title`.
- **406 is not 404.** The route resolved; only the representation is
  unacceptable.

## See also

- [Building a Node API](building-a-node-api.md) — the end-to-end error section
- [Routing & Route Conditions](routing-and-route-conditions.md) — 404/405 routing behavior
- [Request Validation](request-validation.md) — the 422 document
- [Views & Content Negotiation](views-and-content-negotiation.md) — `ProducerView` and 406
- [RFC 9457 — Problem Details for HTTP APIs](https://www.rfc-editor.org/rfc/rfc9457.html) — the problem document contract
