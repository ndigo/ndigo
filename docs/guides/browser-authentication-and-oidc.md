# Browser Authentication & OIDC

Browser apps need three things a server session already has: a current
principal, a guard that redirects unauthenticated navigation, and a safe way to
obtain tokens from an identity provider. The auth client supplies all three,
with a fail-closed OIDC adapter and no claim-only shortcut.

This guide is the browser counterpart to [Authentication & Sessions](authentication-and-sessions.md) (server credentials, sessions,
and JWT). It shows the client state, the route guard, the authorization-code +
PKCE flow, refresh handling, and the server callback bridge used by the
playground app.

**Use for:** browser apps that authenticate against an OIDC provider.

**Not for:** first-party credential login ([Authentication & Sessions](authentication-and-sessions.md)) or non-browser clients.

**Audience:** Browser application developers · **Prerequisites:** [Building a Browser App](building-a-browser-app.md) and [Authentication & Sessions](authentication-and-sessions.md) · **Reference app (monorepo only):** [apps/18-ndigo-auth-playground](https://github.com/ndigo/ndigo/tree/main/apps/18-ndigo-auth-playground)

## What you'll learn

- Hold authentication state in `AuthClient` and restore it on boot.
- Guard navigation with the `@authenticated`/`@authorized` metadata.
- Configure the OIDC adapter without weakening token verification.
- Run the code + PKCE flow with a shared pending store.
- Refresh tokens and bridge the callback to a server session.

## 1. Client state

`AuthClient` is a small state holder over the adapters registered in
`AuthRegistry`:

```ts
import { AuthClient } from '@ndigo/auth-client';

const auth = new AuthClient();

auth.isAuthenticated; // boolean
auth.principal; // Principal | null
auth.principal?.hasRole('admin');
auth.state; // snapshot: principal, token, expiresAt
```

Adapters do the verification. `authenticate(adapterId, credentials)` runs an
adapter's credentials flow, `applyResult(result)` adopts an already-verified
adapter result (such as an OIDC code exchange) directly, `validate(adapterId)`
re-checks the current token, `init(adapterId, token)` restores a session after
a reload, and `logout(adapterId)` clears the state.

```ts
const storedIdToken = sessionStorage.getItem('oidc-id-token');
if (storedIdToken) {
    await auth.init('oidc', storedIdToken);
}
```

For OIDC, restore from the verified **ID token** (`result.idToken`): `init`
calls `validate`, which verifies ID-token signature, issuer, audience, and
expiry. An opaque access token cannot be verified this way.

Where you store the token is a security decision: `sessionStorage` limits
lifetime but is still readable by injected script. A server-owned `HttpOnly`
session cookie is the stronger option when the backend can hold the token; the
browser then keeps only the auth state, not the credential.

## 2. The route guard

`ClientAuthGuard` reads the same auth metadata the server guard uses
(`@authenticated` / `@authorized`) and returns a redirect path or `null`:

```ts
import { ClientAuthGuard } from '@ndigo/auth-client';

const guard = new ClientAuthGuard(auth, '/login', '/forbidden');
const redirect = await guard.preNavigate(handler);
if (redirect) {
    window.location.assign(redirect);
}
```

A route with no auth metadata is allowed. A missing principal redirects to
login; a missing role redirects to forbidden. Call the guard before the router
commits the navigation, so the protected view never renders for an
unauthenticated user.

Pass the router's handler (`chain.handler`, a `RouteHandlerMethod`) or the
`{ handler, method }` shape: the guard unwraps it like the server guard, so both
class-level and method-level `@authenticated`/`@authorized` declarations resolve.
A bare controller instance only exposes class-level metadata (method-level
metadata needs the method name).

### Guarding hash routes

In a `HashRouter` app (the `createWebApplication` preset), `window.location.assign(redirect)`
is wrong: it asks the server for `/login` instead of navigating to `#/login`.
Use `createAuthGuardInterceptor`, which checks the guard before the navigation
commits and redirects through the router afterwards:

```ts
import { createAuthGuardInterceptor, ClientAuthGuard } from '@ndigo/auth-client';
import { HANDLER_MAPPING } from '@ndigo/dispatcher';

const app = await createWebApplication([AppConfiguration], {
    beforeNavigate: ({ context, router }) => {
        const mapping = context.getValue(HANDLER_MAPPING);
        router.addInterceptor(
            createAuthGuardInterceptor({
                guard: new ClientAuthGuard(auth, '/login', '/forbidden', { returnTo: true }),
                router,
                resolveHandler: (route) => mapping.getHandler(route)?.handler,
            })
        );
    },
});
```

- `preHandle` resolves the route's handler, asks the guard with the requested
  path, and aborts the navigation (`false`) when the guard returns a redirect.
- `afterCompletion` performs the redirect with `router.navigate(...)` and does
  **not** await it: `HashRouter`/`BrowserRouter` serialize navigations, so
  awaiting a new navigation inside the current one deadlocks.
- With `returnTo: true` the login redirect carries `?returnTo=<encoded requested path>`
  (e.g. `/login?returnTo=%2Fapp%2Fincidents`). The login page reads it with
  `queryValue('returnTo')` and navigates there after signing in.
- The same interceptor works with `BrowserRouter`.

If you wire the guard by hand, pass the route's handler and requested path to
`guard.preNavigate(handler, requestedPath)` and redirect through the router,
never `window.location.assign`, under hash routing.

### Reacting to auth changes

`AuthClient.onChange(listener)` subscribes to state changes (`authenticate`,
`validate`, `init`, `refresh`, `logout`) and returns an unsubscribe function:

```ts
const stop = auth.onChange((state) => {
    navElement.hidden = !state.isAuthenticated;
});
```

## 3. OIDC without a weaker mode

`OIDCAdapter` requires one trusted verification source at construction:

- `jwksUrl` — verify signatures against the provider's JWKS.
- `discovery: true` — fetch `{issuer}/.well-known/openid-configuration`; the
  document's `issuer` must match exactly.
- `tokenValidator` — a custom signature-verification callback.

There is no claim-only mode. Construction throws if none is provided.

```ts
import { AuthRegistry, OIDCAdapter } from '@ndigo/auth-client';

const adapter = new OIDCAdapter({
    issuer: 'https://accounts.example.com',
    clientId: 'your-client-id',
    redirectUri: 'https://app.example.com/callback',
    scopes: ['openid', 'profile', 'email'],
    discovery: true,
});

AuthRegistry.register(adapter);
```

Public SPAs use PKCE without a client secret; confidential clients add
`clientSecret`. The adapter implements the authorization-code flow with PKCE
(S256), `state`, and `nonce`; `exchangeCodeForTokens` consumes the pending state
exactly once and verifies the ID token before returning an `AuthResult`.

The returned principal takes `id` from the ID token's `sub` and `name` from its
`name` claim, then `preferred_username`, then `'Unknown'`. Treat `id` as the
identity and `name` as display text only.

## 4. The pending store

The pending `state`, `nonce`, and PKCE verifier normally live in memory, which
ties the flow to one adapter instance. A provider redirect reloads the page (or
lands on another instance), so inject a store backed by storage the callback can
read:

```ts
import { OIDCAdapter, type PendingAuthorizationStore } from '@ndigo/auth-client';

const pendingStore: PendingAuthorizationStore = {
    kind: 'session-storage',
    get: async (state) => {
        const raw = sessionStorage.getItem(`oidc-pending:${state}`);
        return raw ? JSON.parse(raw) : null;
    },
    set: async (state, pending) => {
        sessionStorage.setItem(`oidc-pending:${state}`, JSON.stringify(pending));
    },
    delete: async (state) => {
        sessionStorage.removeItem(`oidc-pending:${state}`);
    },
};
```

Use the same idea for `refreshStore` when a refresh may arrive on another
instance. Shipped durable servers-side stores implement both seams:
`LibSQLPendingAuthorizationStore` / `LibSQLRefreshTokenStore` /
`LibSQLOIDCRefreshTokenVault` (`@ndigo/orm-drizzle`) and
`RedisPendingAuthorizationStore` / `RedisRefreshTokenStore` /
`RedisOIDCRefreshTokenVault` (`@ndigo/redis/oidc`). Entries are single-use; an
unknown, expired, or replayed state fails closed with `invalid_state`.

## 5. The flow

```ts
// 1. Start the flow.
const request = await adapter.createAuthorizationRequest();
window.location.assign(request.url);

// 2. On the redirect URI (a fresh page load):
const params = new URLSearchParams(window.location.search);
const code = params.get('code');
const state = params.get('state');
if (code && state) {
    const result = await adapter.exchangeCodeForTokens(code, state);
    auth.applyResult(result);
    sessionStorage.setItem('oidc-id-token', result.idToken);
}
```

`exchangeCodeForTokens` returns the principal, token (the access token when
issued, else the ID token), `idToken`, expiry, and — when the provider issues
one — a `refreshToken` bound to the verified subject. Adopt it with
`auth.applyResult(result)` rather than `auth.init('oidc', result.token)`: the
adapter has already verified the flow, so `applyResult` sets the principal,
token, and expiry immediately and seeds the refresh token — no second
validation round-trip.

`client.refresh('oidc')` presents the captured refresh token, rotates it when
the provider rotates, and updates the client state and expiry. A provider
rejection (`400 invalid_grant` for expired/revoked/rotated tokens) surfaces as
an `OIDCError` with code `invalid_token`, not a transport error.

Because `result.token` may be an opaque access token, persist
`result.idToken` (not `result.token`) to re-verify the session after a reload:

```ts
const storedIdToken = sessionStorage.getItem('oidc-id-token');
if (storedIdToken) await auth.init('oidc', storedIdToken);
```

Many providers gate refresh tokens behind `offline_access` and explicit
consent: request the scope, and set `prompt: 'consent'` where required. Without
it, the scope is silently dropped and no refresh token is issued.

## 6. The server callback bridge

A browser-only flow leaves the refresh token in the browser. For a confidential
server client, use the shipped **`OIDCSessionBridge`** (`@ndigo/auth-server`):
the server performs the OIDC authorization-code + PKCE exchange and ID-token
verification, issues an opaque framework session through the injected
`SessionStore`, keeps the provider refresh token server-side, and sets an
opaque `HttpOnly` session cookie. The browser never sees the provider's refresh
or access token; protected routes validate the cookie through
`AuthRouteGuard(..., 'oidc')`.

Wire the bridge with durable shared stores so a redirect or refresh can land on
any instance — `LibSQLPendingAuthorizationStore`, `LibSQLRefreshTokenStore`,
`LibSQLOIDCRefreshTokenVault` (`@ndigo/orm-drizzle`) or the
`@ndigo/redis/oidc` equivalents — and any `SessionStore` (for example
`LibSQLSessionStore` for restart-surviving sessions):

```ts
import { AuthServer, OIDCSessionBridge } from '@ndigo/auth-server';
import {
    LibSQLOIDCRefreshTokenVault,
    LibSQLPendingAuthorizationStore,
    LibSQLRefreshTokenStore,
    LibSQLSessionStore,
} from '@ndigo/orm-drizzle';

const url = 'file:./auth.db';
const sessions = new LibSQLSessionStore({ url });
await sessions.initialize();

const redirectUri = 'https://app.example.com/login/oidc/callback';
const oidc = new OIDCSessionBridge({
    oidc: {
        issuer: 'https://id.example.com',
        clientId: 'my-app',
        clientSecret: process.env.OIDC_CLIENT_SECRET!, // stays on the server
        redirectUri,
        scopes: ['openid', 'profile', 'email', 'offline_access'],
        prompt: 'consent',
        discovery: true,
        pendingStore: new LibSQLPendingAuthorizationStore({ url }),
        refreshStore: new LibSQLRefreshTokenStore({ url }),
    },
    sessionStore: sessions,
    refreshTokenVault: new LibSQLOIDCRefreshTokenVault({ url }),
});

const authServer = new AuthServer().register(oidc);
```

Mount the callback at the configured redirect URI's path with a
configuration-derived route path (`@getMapping(callbackPath)` below) — no
catch-all route and no fixed `/auth/oidc/` prefix. The controller's callback
route redeems the code and puts the returned opaque session token in the
`HttpOnly` cookie (`setSessionCookie` is shipped by `@ndigo/platform-node`; the
full start/callback/refresh/logout controller is in the
[`@ndigo/auth-server` README](../../packages/ndigo-auth-server/README.md#server-side-oidc-session-bridge)):

```ts
import '@tsmetadata/polyfill';
import type { OIDCSessionBridge } from '@ndigo/auth-server';
import { OIDCError } from '@ndigo/auth-server';
import { getMapping, parameters, queryValue, requestMapping, routeValue } from '@ndigo/dispatcher';
import { ResponseEntity, ResponseStatuses, setSessionCookie } from '@ndigo/platform-node';
import type { Route } from '@ndigo/router';

// The configured redirect URI (the same value passed to OIDCSessionBridge).
const redirectUri = 'https://app.example.com/login/oidc/callback';

// A configuration-derived path resolver runs at boot registration, so the
// callback mounts at the exact redirect path — no catch-all and no fixed
// `/auth/oidc/` prefix. `ndigo inspect` and OpenAPI list `/login/oidc/callback`.
const callbackPath = () => new URL(redirectUri).pathname;

@requestMapping('/')
export class OidcCallbackController {
    readonly #bridge: OIDCSessionBridge;

    constructor(bridge: OIDCSessionBridge) {
        this.#bridge = bridge;
    }

    @getMapping('/oidc/start')
    async start() {
        const request = await this.#bridge.createAuthorizationRequest();
        return ResponseEntity.redirect(request.url);
    }

    @getMapping(callbackPath)
    @parameters({ code: queryValue('code'), state: queryValue('state'), route: routeValue() })
    async callback(code: string | null, state: string | null, route: Route) {
        if (typeof code !== 'string' || code === '' || typeof state !== 'string' || state === '') {
            return new ResponseEntity({ error: 'missing_code_and_state' }, ResponseStatuses.BAD_REQUEST);
        }
        try {
            const result = await this.#bridge.completeSignIn(code, state);
            setSessionCookie(route, result.token); // HttpOnly, SameSite=Lax, Secure
            return ResponseEntity.seeOther('/');
        } catch (error) {
            if (error instanceof OIDCError && error.code === 'invalid_state') {
                return new ResponseEntity({ error: 'invalid_state' }, ResponseStatuses.UNAUTHORIZED);
            }
            return new ResponseEntity({ error: 'oidc_exchange_failed' }, ResponseStatuses.UNAUTHORIZED);
        }
    }
}
```

Install `AuthRouteGuard(authServer, sessionToken, 'oidc', { wwwAuthenticate: null })`
where `sessionToken` reads `getNodeRequest(route)?.cookies?.[SESSION_COOKIE] ?? null`
(optionally with `NodeSessionRouteHandlerInterceptor` when handlers bind the
session bag). The bridge validates live sessions and, when configured with
`userStore` / `resolvePrincipal`, enforces the application account mapping;
`refresh(sessionToken)` exchanges the server-held provider refresh token and
rotates the opaque session, and `logout(sessionToken)` deletes both. See
[Authentication & Sessions §4](authentication-and-sessions.md#4-server-sessions)
for the session contract. Use the browser-only flow when the backend cannot
hold the token; use the server bridge when it can.

## 7. Browser CSP for OIDC providers

The platform's default CSP sets `connect-src 'self'`, which blocks the
browser's `fetch` calls to an OIDC provider on another origin — including the
discovery document (`{issuer}/.well-known/openid-configuration`), JWKS, token
endpoint, and end-session endpoint. Rather than rewriting `Content-Security-Policy`
in every handler, resolve the provider's origins once at boot and hand them to
the security-headers interceptor:

```ts
import { resolveOidcConnectSources } from '@ndigo/auth-client';
import { SecurityHeadersRouteHandlerInterceptor } from '@ndigo/platform-node';

const connectSrc = await resolveOidcConnectSources({
    issuer: 'https://accounts.example.com',
    clientId: 'your-client-id',
    redirectUri: 'https://app.example.com/callback',
    discovery: true,
});

mapping.interceptors.splice(0, 1, new SecurityHeadersRouteHandlerInterceptor({ connectSrc }));
```

`resolveOidcConnectSources` (or `OIDCAdapter.getCspConnectSources()`)
includes the issuer origin, a configured `jwksUrl` origin, and the origins of
every endpoint the discovery document advertises — including providers whose
`token_endpoint` or `jwks_uri` lives on a different origin than the issuer. The
returned origins are deduplicated and sorted, and follow the adapter's URL
trust rules (HTTPS, loopback exempt). The interceptor's `connectSrc` option
accepts a static array, a `Promise`, or a per-route resolver
(`(route) => sources`), and merges the tokens into Helmet's `connect-src`
without disturbing the rest of the policy. For a server-side
`OIDCSessionBridge` flow, the browser only calls your own callback route, so no
provider origins need to be allowed in the page's CSP.

## 8. Pitfalls

- **No claim-only verification.** The adapter refuses to construct without
  JWKS, discovery, or a custom validator.
- **The default CSP blocks cross-origin OIDC fetches.** The page's
  `connect-src 'self'` stops discovery, JWKS, and token fetches to a remote
  provider until you merge `resolveOidcConnectSources(...)` into
  `SecurityHeadersRouteHandlerInterceptor`'s `connectSrc` option (§7).
- **The default pending store is instance-affine.** A page reload without a
  shared store fails the state check.
- **State and nonce are single-use.** Do not retry an exchange with the same
  state; restart the flow.
- **A refresh token is not an access token.** Presenting an access/ID token to
  `refresh` is rejected before any network call.
- **Use the ID token for re-validation.** `result.token` can be an opaque access
  token; pass `result.idToken` to `validate`/`init` after a reload.
- **Client state is not authorization.** The server must still enforce roles;
  the browser guard is UX, not a security boundary.
- **`sessionStorage` is not a vault.** Prefer an `HttpOnly` server session when
  the backend can own the credential; `OIDCSessionBridge` keeps provider
  refresh tokens server-side and gives the browser only the opaque cookie.
- **Server stores must be shared across instances.** The adapter's default
  pending/refresh stores and the bridge's vault are in-memory; inject the
  libSQL or Redis stores for multi-process deployments.

## See also

- [Authentication & Sessions](authentication-and-sessions.md) — server credentials, sessions, JWT, and the callback bridge
- [Building a Browser App](building-a-browser-app.md) — the browser preset and router
- [Security Hardening](security-hardening.md) — cookies, CORS, and CSRF
- [`@ndigo/auth-client`](../../packages/ndigo-auth-client/README.md) — `AuthClient`, guard, OIDC adapter
- [apps/18-ndigo-auth-playground](https://github.com/ndigo/ndigo/tree/main/apps/18-ndigo-auth-playground) — six auth modes, including OIDC + PKCE
- [OAuth 2.0 (RFC 6749)](https://www.rfc-editor.org/rfc/rfc6749) — the authorization framework Ndigo implements
- [OpenID Connect Core 1.0](https://openid.net/specs/openid-connect-core-1_0.html) — the identity layer on top of OAuth 2.0
- [RFC 7636 — Proof Key for Code Exchange (PKCE)](https://www.rfc-editor.org/rfc/rfc7636) — the code exchange this flow uses
