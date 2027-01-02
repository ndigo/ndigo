# Authentication & Sessions

Users need to sign in, stay signed in, and be protected from common attacks. Ndigo gives you password hashing, credential login, opaque cookie sessions, and JWT issuance in one package, with rate limiting and CSRF built in.

**Use for:** first-party login, session management, and token-based auth for APIs.

**Not for:** social login or SSO; use OIDC ([Browser Authentication & OIDC](browser-authentication-and-oidc.md)) for identity providers — its server bridge still issues the same opaque session covered here. Don't use JWTs for browser sessions unless you have a specific reason.

The machinery spans `@ndigo/auth-core` (contracts), `@ndigo/auth-server` (stores and adapters), and `@ndigo/platform-node` (cookies, interceptors).

**Audience:** Node application developers · **Prerequisites:** [Building a Node API](building-a-node-api.md) · **Reference app (monorepo only):** [apps/18-ndigo-auth-playground](https://github.com/ndigo/ndigo/tree/main/apps/18-ndigo-auth-playground), [apps/05-ndigo-api](https://github.com/ndigo/ndigo/tree/main/apps/05-ndigo-api)

## What you'll learn

- Hash passwords and verify credentials safely.
- Issue opaque cookie sessions and rotate on elevation.
- Know what `Principal.name` holds for each adapter.
- Issue, refresh, and revoke JWTs.
- Guard routes by authentication and role.
- Know that role metadata is exact-match and how to express "at least this rank".
- Apply the rate-limit, CSRF, and trusted-proxy posture.

## 1. Quickstart (server-rendered cookie flow)

```ts
import { AuthRegistry, DelegatingPasswordEncoder } from '@ndigo/auth-core';
import { ScryptPasswordEncoder } from '@ndigo/auth-core/scrypt'; // Node-only (node:crypto)
import { CredentialsAuthAdapter, InMemoryUserStore, InMemorySessionStore } from '@ndigo/auth-server';

const encoder = new DelegatingPasswordEncoder({ scrypt: new ScryptPasswordEncoder() }, 'scrypt');

// Zero-wiring alternative: `AuthAutoConfiguration` (from `@ndigo/auth-server`)
// registers an in-memory session/user store, scrypt password encoder, and
// `AuthServer` as context entries — apps that need durable stores override
// the `sessionStore` / `userStore` entries instead of constructing them here.

function initAuth(): void {
    AuthRegistry.register(
        new CredentialsAuthAdapter({
            userStore, // your UserStore — typically ndigo-orm backed (see §3)
            passwordEncoder: encoder,
            sessionStore: new InMemorySessionStore(), // or your SessionStore
        })
    );
}
```

The adapter implements the existing `AuthAdapter` seam — `AuthServer`,
`AuthRouteGuard` and `validateAny` explicit-scheme selection consume it
unchanged. Login/logout/`/me` wiring (cookie in, cookie out):
`setSessionCookie(route, token)` / `clearSessionCookie(route)` from
`@ndigo/platform-node`; the `__Host-ndigo-session` cookie is HttpOnly +
SameSite=Lax + Path=/ + **Secure by default**. The `__Host-` prefix
_mandates_ `Secure` (alongside `Path=/` and no `Domain`), so
`{ secure: false }` with the default name fails loudly; for plain-HTTP dev
pass an explicit unprefixed `name` and read it back with the same name.
`NodeSessionRouteHandlerInterceptor(sessionStore)` fills the
`request.session` bag (`principal`/`token`) before dispatch so
`requestSessionValue('principal')` binds for cookie-authenticated
requests.

**Reading the acting principal from a service.** Code called inside a Node
dispatch reads the principal ambiently with `currentPrincipal()`
(`@ndigo/platform-node`) — the same session bag the interceptor fills, no
parameter plumbing. It returns `null` for anonymous callers, for pipelines
that fill no bag (token-only guards), and outside dispatch (startup, timers,
socket frame handlers — socket code reads `session.attributes.principal`).

```ts
import { currentPrincipal } from '@ndigo/platform-node';

export class AuditService {
    record(event: AuditEvent): void {
        const actor = currentPrincipal(); // Principal | null
        this.#sink.append({ ...event, actorId: actor?.id ?? null });
    }
}
```

Prefer this over binding `principal: requestSessionValue('principal')` as a
handler parameter — especially on advised/audited methods, where every
parameter joins the recorded argument evidence (see
[Method Interception & Resilience](method-interception-and-resilience.md) §7).
Inside a handler that already checks authz, `currentPrincipal()` returns the
same principal without the extra parameter.

For the complete login/logout/me controller, the generic 401, and the exact
interceptor installation (including the `beforeStart` / `bootNodeApp` caveat),
see [`@ndigo/auth-server` → Cookie session quickstart](../../packages/ndigo-auth-server/README.md#cookie-session-quickstart).

## 2. Password hashing

`PasswordEncoder` (`encode`/`verify`/`needsRehash`) — the reference shape with
Ndigo names. Hashes are self-describing: `{scrypt}$ln=17,r=8,p=1$<salt>$<hash>`
(cost parameters embedded), so parameter bumps never invalidate stored
hashes. `DelegatingPasswordEncoder` dispatches on the `{scheme}` prefix;
an unknown scheme **throws** (fail closed — no plaintext fallthrough).
`needsRehash(encoded)` is the migration hook: rehash on login when the
stored scheme/params no longer match the configured default.

- **scrypt** (`node:crypto`) is the reference implementation — zero
  dependencies, platform-audited. Default `ln=17` (OWASP floor, ~128 MiB).
- **argon2id is deliberately deferred**: adding it later is a
  new prefix + adapter + a config line; old hashes keep verifying and
  `needsRehash` migrates logins.
- `verify` derives with the **stored** parameters, never the encoder's
  current ones — older, cheaper hashes stay valid until rehashed.

## 3. The user store is app-owned

`UserStore` (`findByUsername`, `findById`, `incrementTokenVersion`) is a
contract, not a product: user storage is application data. Implement it
over a `ndigo-orm` entity:

```ts
class OrmUserStore implements UserStore {
    async findByUsername(username: string): Promise<UserRecord | null> {
        const user = await em.find(User, { username }); // your query
        return (
            user && {
                id: user.id,
                username: user.username,
                passwordHash: user.passwordHash, // PasswordEncoder output
                roles: user.roles,
                tokenVersion: user.tokenVersion,
                disabled: user.disabled,
            }
        );
    }
    // findById equivalent; incrementTokenVersion is a single atomic
    // `UPDATE users SET token_version = token_version + 1 WHERE id = ?`.
}
```

`InMemoryUserStore` (`@ndigo/auth-server`) ships for tests and demos — never
a production store. The credentials adapter equalizes timing for unknown
users (dummy-hash verify), so error responses should be one generic
message (`InvalidCredentialsError`); disabled accounts and accounts
without a hash never authenticate.

## 4. Server sessions

`SessionStore` (`kind`, `create`, `get`, `rotate`, `delete`,
`deleteForUser`) with TTL enforced on read. Opaque 32-byte tokens — not JWTs: trivially revocable,
no replay window. `InMemorySessionStore` is the reference; the durable
[`LibSQLSessionStore`](../../packages/ndigo-orm-drizzle/README.md) (`kind:
'libsql'`) implements the same contract: explicit `initialize` to
provision the `ndigo_sessions` table, atomic rotation (exactly one contender;
absolute expiry preserved), strict record decoding, and `dispose`/`destroy`
for container shutdown (`destroy` is the `Destroyable` bridge; owned clients
close exactly once; injected clients are borrowed unless
`ownsClient: true`). Injected clients must use `intMode: 'number'` — strict
decoding rejects bigint/string modes. Redis can
use the same contract later (the `kind` identifier matches
`QueueMessageStore`). Session **rotation** on login (fixation protection): the
in-memory store deletes the old id before issuing the new one; the LibSQL
store replaces it atomically in one guarded update. Cookies:
HttpOnly + SameSite=Lax + Secure, `Max-Age=0` clear on logout. Naming:
`SESSION_COOKIE = '__Host-ndigo-session'` (the `__Host-` prefix mandates
`Secure`; see §1).

### OIDC federated sessions

`OIDCSessionBridge` (`@ndigo/auth-server`) runs the OIDC authorization-code +
PKCE exchange server-side, verifies the ID token, and issues an opaque session
for the federated principal through the same `SessionStore` (`LibSQLSessionStore`
for durability) — the browser only receives the `HttpOnly` session cookie and
the provider refresh token stays server-side in an `OIDCRefreshTokenVault`.
Register the bridge on `AuthServer` (`id: 'oidc'`) and guard protected routes
with `AuthRouteGuard(authServer, sessionToken, 'oidc', { wwwAuthenticate: null })`.
Durable pending/refresh/vault stores ship as `LibSQLPendingAuthorizationStore`,
`LibSQLRefreshTokenStore`, and `LibSQLOIDCRefreshTokenVault` in
`@ndigo/orm-drizzle`, and as `RedisPendingAuthorizationStore`,
`RedisRefreshTokenStore`, and `RedisOIDCRefreshTokenVault` in
`@ndigo/redis/oidc`. Full controller wiring is in
[Browser Authentication & OIDC §6](browser-authentication-and-oidc.md#6-the-server-callback-bridge)
and the [`@ndigo/auth-server` README](../../packages/ndigo-auth-server/README.md#server-side-oidc-session-bridge).

### Revoking a user everywhere

```ts
import { AuthRegistry, type CredentialsAuthAdapter } from '@ndigo/auth-core';
// (the concrete adapter is exported by @ndigo/auth-server)

const credentials = AuthRegistry.getAdapter('credentials') as CredentialsAuthAdapter;
const { sessions, tokenVersion } = await credentials.logoutAll(userId);
```

`logoutAll(userId)` deletes every live session of the account
(`SessionStore.deleteForUser`) and advances its `tokenVersion`, which also
invalidates every outstanding JWT the `JWTAdapter` issued for the account.
Disabling or deleting the account has the same effect without an explicit
call: `validate`/`refresh` consult the live user record, so a disabled
account's sessions and JWTs stop validating immediately (SE-7). Opaque
sessions deliberately do **not** compare `tokenVersion` — JWT refresh
rotation advances that counter and must never log server sessions out;
sessions revoke by deletion.

Role edits do **not** reach live sessions. A session stores the `Principal`
snapshot from login, and `CredentialsAuthAdapter.validate` returns that stored
snapshot after checking only that the account is still enabled, so an account
whose roles changed keeps its old roles until the session ends. After writing
new roles, call `logoutAll(userId)`: the edited user is signed out (and must
log in again), and the next session carries the new roles.

## 5. Principal identity

Every adapter materializes the same `Principal` shape (`id`, `name`, `roles`,
`scopes`). `id` is the stable identity; `name` is display text, not an
identifier, and what it holds depends on the adapter that produced it:

| Adapter                               | `Principal.name`                                                            |
| :------------------------------------ | :-------------------------------------------------------------------------- |
| `CredentialsAuthAdapter.authenticate` | the account's `username`                                                    |
| `JWTAdapter` issuance/refresh         | the account's `username`                                                    |
| `JWTAdapter.validate` (verified JWT)  | the `name` claim, else `email`, else `'Unknown'`                            |
| `OIDCAdapter` (browser)               | the ID token's `name` claim, else `preferred_username`, else `'Unknown'`    |
| `OIDCSessionBridge` (server)          | the same verified ID-token claims (or the app's `resolvePrincipal` mapping) |
| `AnonymousPrincipal`                  | `'Anonymous'`                                                               |

Do not store `name` as an author/owner key or join on it: usernames can be
renamed and token claims are provider-controlled. Persist `id` and resolve the
display name at read time. The `/me` endpoint in the quickstart returns
`principal.name` because it is display data.

## 6. Role checks are exact-match

`@authorized('observer')` requires the literal `observer` role: the guard checks
`principal.hasRole`, plain set membership, **not** a hierarchy. A responder or
commander whose role list does not also contain `observer` is denied `403`.
Stacked `@authorized` decorators are ANDed (every listed role must be present),
never ORed.

"Observer or above" therefore needs one of two patterns:

- **A role ladder in the user store** — seed every higher account with the
  lower roles (`commander` also holds `observer`, `responder`), so the exact
  check succeeds. Simple, but every new rank must extend every higher account.
- **An in-handler check** — declare `@authenticated` and test
  `hasAnyRole(...)` yourself:

```ts
@getMapping('/board')
@authenticated
@parameters({ principal: requestSessionValue('principal', { required: true }) })
board(principal: Principal) {
    if (!principal.hasAnyRole('observer', 'responder', 'commander')) {
        throw new ApplicationError('Forbidden', {
            disposition: 'client',
            problemStatus: { code: 403, text: 'Forbidden' },
            problemType: 'urn:ndigo:auth:forbidden',
        });
    }
    return this.#board.render(principal);
}
```

`hasRole` is exact, `hasAnyRole` is any-of; neither knows about rank. The
guard's `403` only ever reflects the literal roles you listed.

**Denial shapes and challenge headers.** `AuthRouteGuard` / `AuthMatrixGuard`
`401` is `application/problem+json` with `type: 'urn:ndigo:unauthorized'`,
`title: 'Unauthorized'`, `status: 401`, `error: 'Unauthorized'`, and by default
`WWW-Authenticate: Bearer`. Pass `wwwAuthenticate: null` to the guard to omit
the challenge on cookie-session routes (MCP clients may otherwise try OAuth),
or a custom string such as `'Cookie'`. Guard `403` carries
`type: 'urn:ndigo:forbidden'` with `error: 'Forbidden'`; an in-handler rank
denial using `ApplicationError` carries `type: 'urn:ndigo:auth:forbidden'` and
`detail` instead. For a shared MCP HTTP route, see
[Agent-Facing Surfaces §4](agent-facing-surfaces.md#4-policy-auth-and-telemetry).

### Admin surfaces are app-owned

`UserStore` is a lookup contract (`findByUsername`, `findById`,
`incrementTokenVersion`, `incrementTokenVersionIfCurrent`); it has no list or
role write, and `InMemoryUserStore.upsert` is a test/demo helper, not an admin
API. Account administration belongs to the application: query your own
entity table, or wrap the shipped store with the extra operations you need.

```ts
import type { UserRecord, UserStore } from '@ndigo/auth-core';
import type { CredentialsAuthAdapter } from '@ndigo/auth-server';
import { InMemoryUserStore } from '@ndigo/auth-server';

class AdminUserStore implements UserStore {
    readonly #store: InMemoryUserStore;
    readonly #credentials: CredentialsAuthAdapter;
    readonly #records = new Map<string, UserRecord>();

    constructor(store: InMemoryUserStore, credentials: CredentialsAuthAdapter, seed: readonly UserRecord[]) {
        this.#store = store;
        this.#credentials = credentials;
        for (const record of seed) this.#records.set(record.id, record);
    }

    findByUsername(username: string) {
        return this.#store.findByUsername(username);
    }
    findById(id: string) {
        return this.#store.findById(id);
    }
    incrementTokenVersion(id: string) {
        return this.#store.incrementTokenVersion(id);
    }
    incrementTokenVersionIfCurrent(id: string, expected: number) {
        return this.#store.incrementTokenVersionIfCurrent(id, expected);
    }

    list(): UserRecord[] {
        return [...this.#records.values()];
    }

    async replaceRoles(id: string, roles: readonly string[]): Promise<UserRecord> {
        const current = await this.#store.findById(id);
        if (current === null) throw new Error(`Unknown user ${id}`);
        const next = { ...current, roles };
        this.#store.upsert(next); // demo store only; write your entity in production
        this.#records.set(id, next);
        await this.#credentials.logoutAll(id); // role changes do not reach live sessions (§4)
        return next;
    }
}
```

The wrapper composes rather than subclasses: `InMemoryUserStore` seeds through
its overridable `upsert` in the constructor, so an override runs before the
subclass's field initializers exist. Keep the admin `list()` view in sync with
the store on every write, or list directly from your persistence layer.

## 7. Rate limiting login

Credential endpoints are the brute-force surface — throttle them:

```ts
@postMapping('/login')
@rateLimit({ limit: 5, windowMs: 60_000 })
@parameters({ credentials: bodyValue(), route: routeValue(), contentType: headerValue('content-type') })
async login(credentials: unknown, route: Route, contentType: string | undefined) {
    if (contentTypeBase(contentType) !== String(MediaTypes.APPLICATION_JSON)) {
        return ResponseEntity.unsupportedMediaType({ error: 'Only application/json request bodies are accepted' });
    }
    // …authenticate…
}
```

Login is **JSON-body only**: the handler requires
`Content-Type: application/json` and returns **415** problem+json
(`ResponseEntity.unsupportedMediaType`) otherwise — a cross-site HTML form
cannot send that media type, so this is the CSRF defense when the
interceptor is unwired (see §8).

`@rateLimit` is passive metadata; `RateLimitRouteHandlerInterceptor` (default-on in
`NodeAutoConfiguration.handlerMapping`, like security headers) enforces it
— routes without metadata are untouched. Denial: **429** +
`Retry-After` (seconds) problem document (`urn:ndigo:rate-limited`). The
budget key is `(windowMs, route pattern, peer)` ([Rate Limiting §2](rate-limiting.md#2-where-the-budget-lives)).
The peer component is `NodeRequest.remoteAddress` — the socket peer unless the
direct connection comes from a `trustedProxies` allowlist entry
(`NDIGO_TRUSTED_PROXIES` env): then `X-Forwarded-For` is walked
rightmost-first and the first non-trusted valid IP wins, so spoofed
headers never win; with no trusted proxies configured the socket peer is
used (see §11).

The budgets live in a `RateLimiter` entry (`RATE_LIMITER` token), the
in-process `FixedWindowRateLimiter` by default — one process, one budget.
Under multiple processes the in-memory default multiplies the effective
limit per node; override the entry with a shared-store driver so every node
counts against the **same** budgets: `LibSQLRateLimiter` (`@ndigo/orm-drizzle`)
over the cluster's shared libSQL/SQLite database (no Redis required), or
`@ndigo/redis/rate-limit`'s `RedisRateLimiter` when Redis is available. Both
are **fail-closed** by default; see
[Persistence & Shared Stores §3](persistence-and-shared-stores.md).

**Ordering vs authentication.** The platform mapping runs security headers →
feature gate → rate limit → CORS; session restore and `AuthRouteGuard`
appended to the mapping run after that chain. Anonymous requests to a limited
`@authenticated` route therefore consume its `(windowMs, route pattern, peer)`
budget before the guard returns `401`, and receive `429` before auth once the
budget is exhausted. If anonymous traffic must not be charged, place the
auth/session interceptors ahead of the rate limiter in a custom mapping.

## 8. CSRF on auth mutations

Cookie sessions make mutating routes CSRF targets. Add the
double-submit-cookie interceptor to your handler mapping (one owner per
`handlerMappings` collection — the demo's mapping is owned by the platform
auto-config, so it wires CSRF in a dedicated boot; see the plan's Wave-2
notes):

```ts
mapping.interceptors.push(new CSRFRouteHandlerInterceptor());
```

Every POST/PUT/DELETE/PATCH then requires a matching `X-CSRF-Token` header
(or `csrf_token` body field) against the `__Host-ndigo-csrf` cookie
(SameSite=Lax + Secure + Path=/ by default); safe GETs mint the cookie. The
`__Host-` prefix stops a sibling subdomain from overwriting the cookie
(cookie tossing) — keep `Secure`/`Path=/` and no `Domain` when overriding the
cookie attributes. Without a matching token, login/logout never run — the
interceptor denies before the handler.

**Posture note:** the interceptor is
opt-in and **unwired by default**, so a cookie-session app **must** wire
`CSRFRouteHandlerInterceptor` (or keep every mutating route JSON-only). A cross-site
HTML form always sends `application/x-www-form-urlencoded` (or
`multipart/form-data` / `text/plain`) — it can never send
`application/json` — so `POST /auth/login`'s mandatory
`Content-Type: application/json` gate makes login itself **not
cross-site-postable**: a form post is rejected **415** before
authentication (see §7). `POST /auth/logout` is not JSON-gated, however:
without the interceptor a cross-site form POST still carries the
SameSite=Lax session cookie and forces a logout (nuisance only — no state
to mutate). Wire the interceptor for logout and any additional
cookie-authenticated mutating route.

## 9. JWT issuance, refresh and revocation

`JWTAdapter` validates external tokens (HMAC secret, PEM/JWKS asymmetric,
issuer/audience/expiration) — and with a `userStore` wired it also owns
first-party tokens:

- `issueTokens(subject)` — access + refresh pairs (HS\* configs only;
  asymmetric configs hold no signing key). The `ver` claim snapshots the
  store's **current** `tokenVersion`.
- `validate` — `ver` must equal the account's version. Tokens **without**
  `ver` (external IdP) skip the check, so revocation never rejects tokens
  the adapter didn't version. Cost: one user-record read per validation —
  `revocationCacheTTLMs` trades revocation latency for throughput
  (default 0 = always read, invalidated on refresh/logout). Only access
  tokens authenticate: a framework refresh token (`token_use: 'refresh'`)
  is rejected, as is any present claim that is not `'access'`.
- `refresh(token)` — **version-advancing rotation**: every refresh bumps
  `tokenVersion` and issues a new pair; all older tokens die. Reuse of a
  rotated-out refresh is rejected by construction — no ledger. This means
  concurrent access tokens also die on refresh: correct for short-lived
  access tokens (refresh happens on expiry); long-lived access tokens
  would need a `jti` ledger (follow-up).
- `logout(token)` — verifies, then bumps the version: the whole family
  dies at once. For an explicit user-wide revoke that also deletes every
  live session, use `CredentialsAuthAdapter.logoutAll` (§4).

## 10. Securing management endpoints

`/health` and `/metrics` are **open by default** (documented posture), with
two hardening layers on by default since:

- **Error redaction** — a throwing health indicator reports `DOWN` with the
  stable marker `"error": "unavailable"`; the exception text never reaches
  the wire. Opt into raw messages with
  `ManagementAutoConfiguration({ redactHealthErrors: false })` — only
  sensible behind a guard.
- **Guarded endpoints** — wire an _unconditional_ guard into
  `ManagementAutoConfiguration({ accessGuard })`. The handlers carry no
  `@authenticated`/`@authorized` metadata, so a metadata-driven guard such as
  `AuthRouteGuard` would always permit them — use the shipped
  `BearerTokenGuard` (timing-safe, fail-closed `Authorization: Bearer` check)
  or another guard that checks the request itself. `accessGuardExclude:
  ['health']` leaves selected endpoints (ids or root paths) unguarded for
  orchestrator probes; app-owned mappings use `attachManagementGuard`.

**Bind-address separation .** Management routes share the
application listener and follow its bind address — the platform server
binds `HTTPServerInit.host` (default `127.0.0.1`, loopback). Documented
posture:

1. Bind the whole server to a private interface (`host` option) or firewall
   the management paths at the network boundary (reverse proxy routing
   `/health|/metrics` to an internal listener).
2. Never expose `/health`/`/metrics` on a public interface without the
   `accessGuard`.

A dedicated management listener (the `management.server.port`
equivalent) is recorded as the post-1.0 follow-up; it needs a second
dispatch stack on the platform, and guard + redaction cover the exposure
in the meantime.

## 11. Real client IP behind trusted proxies

`NodeRequest.remoteAddress` — the peer component of the rate-limit budget key
and the address handlers read — is the **socket address** unless you name your
proxies.
Trusting `X-Forwarded-For` from anyone is a spoofing hole; the server
only believes the header when the **direct connection** comes from a
trusted proxy.

```ts
// Wire in a controller/configuration class:
new NodeHTTPServerAdapter(dispatcher, {
    trustedProxies: ['127.0.0.1', '10.0.0.0/8', '::1'],
});
```

Or deploy-time, no code change:

```text
NDIGO_TRUSTED_PROXIES=10.0.0.0/8,2001:db8::/32 node server.js
```

Rules:

- **Default is trust nobody**; list proxy addresses/CIDRs explicitly where
  they sit in front of the server.
- The header is walked from the **rightmost** entry (the proxy closest to
  the server appends last); trusted hops are skipped and the first
  non-trusted valid IP wins — so a client's spoofed leftmost values can
  never win.
- Malformed config (hostnames, ports, bad prefixes) **fails at startup**,
  not silently; [RFC 7239](https://www.rfc-editor.org/rfc/rfc7239.html) `Forwarded` and `X-Forwarded-Proto`/`-Host`
  rewriting remain deferrals.
- Everything reading `remoteAddress` benefits automatically: rate limiting
  keys its peer component per resolved client instead of collapsing into one
  proxy bucket.

## 12. Deferrals (deliberate)

WebAuthn/passkeys, MFA, SAML and additional identity providers (OIDC
authorization-code + PKCE ships as the browser adapter and the server
`OIDCSessionBridge`), RBAC beyond `@authorized`'s role list and
`@authorizedScopes`' scope list, argon2id (additive when needed),
persistent JWT rotation ledger (needed only for long-lived access
tokens). None blocks the 1.0 credential + session story. Durable session
stores ship: `LibSQLSessionStore` (`@ndigo/orm-drizzle`) implements the
contract today; further backends (Redis) reuse it unchanged.

## See also

- [Caching](caching.md) — session stores and TTLs
- [Security Hardening](security-hardening.md) — CORS, CSRF, headers, and rate limits
- [Browser Authentication & OIDC](browser-authentication-and-oidc.md) — the browser client and OIDC flow
- [apps/18-ndigo-auth-playground](https://github.com/ndigo/ndigo/tree/main/apps/18-ndigo-auth-playground) — the runnable auth matrix
- [RFC 7519 — JSON Web Token (JWT)](https://www.rfc-editor.org/rfc/rfc7519) — the token format issued, refreshed, and revoked here
