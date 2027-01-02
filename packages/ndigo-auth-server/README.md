# @ndigo/auth-server

> Server-side authentication coordination and JWT support for Ndigo — Node.js environments, adapters registered in `@ndigo/auth-core`.

`@ndigo/auth-server` provides server-side authentication coordination and JSON Web Token (JWT) support. It is designed for Node.js environments and works with adapters registered in `@ndigo/auth-core`.

## Installation

```bash
pnpm add @ndigo/auth-server
```

Prerequisites for every Ndigo package: Node.js ≥26 and pnpm ≥12.

## Getting Started

```typescript
import { AuthServer } from '@ndigo/auth-server';

const authServer = new AuthServer();

// The adapter must already be registered via `AuthRegistry.register` —
// an unknown adapter id throws instead of allowing the token through.
const principal = await authServer.validate('oidc', 'eyJhbGc...');

if (principal) {
    console.log(`Validated: ${principal.name}`);
}
```

## Usage

### Multi-Adapter Validation

```typescript
import { AuthServer } from '@ndigo/auth-server';

const authServer = new AuthServer();

// Try an explicit list of adapters (in fallback order) until one succeeds.
// Unknown adapter IDs throw — a token can never be accepted by a scheme
// that was not deliberately selected.
const principal = await authServer.validateAny('token', ['oidc', 'jwt']);

if (principal) {
    console.log(`Authenticated via: ${principal.id}`);
}
```

### Using the Route Guard

`AuthRouteGuard` is a `RouteHandlerInterceptor`: register it on the handler
mapping and it enforces the `@authenticated` / `@authorized` metadata that
`@ndigo/auth-core` writes onto handlers, before dispatch. Handlers without
that metadata pass untouched.

```typescript
import { AuthRouteGuard, AuthServer } from '@ndigo/auth-server';
import { HTTPHeaders } from '@ndigo/http';
import { getNodeRequest } from '@ndigo/platform-node';
import { type Route } from '@ndigo/router';

const authServer = new AuthServer();

// Token extractor: return the credential for the route, or `null` to deny.
const bearerToken = (route: Route): string | null => {
    const authorization = HTTPHeaders.AUTHORIZATION.get(getNodeRequest(route)?.headers ?? {});
    return HTTPHeaders.AUTHORIZATION.bearerToken(authorization) ?? null;
};

// One guard validates against exactly one adapter id — never a fallback list.
const guard = new AuthRouteGuard(authServer, bearerToken, 'jwt');

// `mapping` is the application's handler mapping.
mapping.interceptors.push(guard);
```

Denials fail closed with an explicit `InterceptorDenial` — `401` for a
missing or invalid token, `403` for missing roles — overridable through the
fourth constructor argument
(`{ unauthenticatedStatus, forbiddenStatus, wwwAuthenticate }`). A `401` sends
`WWW-Authenticate: Bearer` by default; pass `wwwAuthenticate: null` for
cookie-session routes (so MCP clients do not try OAuth) or a custom scheme
string such as `'Cookie'`. `AuthMatrixGuard` accepts the same `wwwAuthenticate`
option in its init object.

Roles are exact-match (`principal.hasRole`), with no hierarchy, and stacked
`@authorized` decorators require every listed role. For "observer or above",
use `@authenticated` and check `hasAnyRole('observer', 'responder', ...)` in
the handler (or grant higher accounts the lower roles) — see
[Authentication & Sessions §6](../../docs/guides/authentication-and-sessions.md#6-role-checks-are-exact-match).

### Cookie session quickstart

This is the complete credential-session path: build the in-memory pieces, add
`login`/`logout`/`me`, and install the two interceptors. It mirrors the auth
playground and the consumer demo.

#### 1. Users, sessions, adapter

```typescript
import { ScryptPasswordEncoder } from '@ndigo/auth-core/scrypt';
import { AuthServer, CredentialsAuthAdapter, InMemorySessionStore, InMemoryUserStore } from '@ndigo/auth-server';

const passwordEncoder = new ScryptPasswordEncoder();
const userStore = new InMemoryUserStore([
    {
        id: 'usr_demo',
        username: 'demo',
        passwordHash: passwordEncoder.encode('demo'), // hash once; never store plaintext
        roles: ['admin'],
    },
]);
const sessionStore = new InMemorySessionStore();
const credentials = new CredentialsAuthAdapter({
    userStore,
    passwordEncoder,
    sessionStore,
    sessionTTLMs: 30 * 60 * 1000,
});
const authServer = new AuthServer().register(credentials);
```

`encode` is synchronous, so the store is constructed after the hashes exist.
`AuthAutoConfiguration` can register equivalent in-memory entries; the explicit
form keeps the moving parts visible.

#### 2. The three routes

```typescript
import '@tsmetadata/polyfill';
import { authenticated, authorized } from '@ndigo/auth-core';
import { AUTH_SERVER, AuthServer, InvalidCredentialsError } from '@ndigo/auth-server';
import { AsApplicationContextAware } from '@ndigo/context';
import { ApplicationError } from '@ndigo/core';
import {
    cookieValue,
    getMapping,
    parameters,
    postMapping,
    requestMapping,
    routeValue,
    validatedBody,
} from '@ndigo/dispatcher';
import { SESSION_COOKIE, clearSessionCookie, setSessionCookie } from '@ndigo/platform-node';
import type { Route } from '@ndigo/router';
import { z } from 'zod';
import { authServer, credentials } from './auth'; // step 1

const loginSchema = z.object({
    username: z.string().trim().min(1),
    password: z.string().min(1),
});

const unauthorized = () =>
    new ApplicationError('Unauthorized', {
        disposition: 'client',
        problemStatus: { code: 401, text: 'Unauthorized' },
        problemType: 'urn:ndigo:auth:unauthorized',
    });

@requestMapping('/auth')
export class AuthController extends AsApplicationContextAware(class {}) {
    get authServer(): AuthServer {
        return this.applicationContext!.getValue(AUTH_SERVER);
    }

    @postMapping('/login')
    @parameters({ body: validatedBody(loginSchema), route: routeValue() })
    async login(body: z.infer<typeof loginSchema>, route: Route) {
        let result;
        try {
            result = await credentials.authenticate(body);
        } catch (error) {
            // One generic denial: never reveal whether the user exists.
            if (error instanceof InvalidCredentialsError) throw unauthorized();
            throw error;
        }
        if (!result.principal || !result.token) throw unauthorized();
        setSessionCookie(route, result.token);
        return { id: result.principal.id, name: result.principal.name, roles: result.principal.roles };
    }

    @postMapping('/logout')
    @parameters({ token: cookieValue(SESSION_COOKIE), route: routeValue() })
    async logout(token: string | undefined, route: Route) {
        if (token) await credentials.logout(token);
        clearSessionCookie(route);
        return { loggedOut: true };
    }

    @getMapping('/me')
    @parameters({ token: cookieValue(SESSION_COOKIE) })
    async me(token?: string) {
        if (!token) throw unauthorized();
        const principal = await authServer.validate('credentials', token);
        if (!principal) throw unauthorized();
        return { id: principal.id, name: principal.name, roles: principal.roles };
    }
}
```

Protect any handler with the decorators: `@authenticated` requires a valid
session; `@authorized('admin')` also requires that exact role. The guard returns
`401` for a missing/invalid session and `403` for a signed-in principal without
the role.

```typescript
import { authenticated } from '@ndigo/auth-core';
import { getMapping } from '@ndigo/dispatcher';

class AdminController {
    @authenticated
    @getMapping('/admin')
    admin() {
        return { ok: true };
    }
}
```

#### 3. Install the interceptors

`NodeSessionRouteHandlerInterceptor` restores the principal from the cookie into the
request session; `AuthRouteGuard` enforces the decorators. Register the session
interceptor first.

```typescript
import type { ApplicationContext } from '@ndigo/context';
import { HANDLER_MAPPING } from '@ndigo/dispatcher';
import { AuthRouteGuard } from '@ndigo/auth-server';
import { getNodeRequest, NodeSessionRouteHandlerInterceptor, SESSION_COOKIE } from '@ndigo/platform-node';
import type { Route } from '@ndigo/router';
import { authServer, sessionStore } from './auth'; // step 1

export function installAuthInterceptors(context: ApplicationContext): void {
    const mapping = context.getValue(HANDLER_MAPPING);
    mapping.interceptors.push(new NodeSessionRouteHandlerInterceptor(sessionStore));

    // Fail closed: a missing cookie is `null`, not `undefined`.
    const sessionToken = (route: Route): string | null => getNodeRequest(route)?.cookies?.[SESSION_COOKIE] ?? null;
    // Cookie session: omit `WWW-Authenticate: Bearer` so clients do not try OAuth.
    mapping.interceptors.push(new AuthRouteGuard(authServer, sessionToken, 'credentials', { wwwAuthenticate: null }));
}
```

Call it before the server accepts requests:

```typescript
const app = await createNodeApplication([AppConfiguration], {
    beforeStart: async (context) => {
        installAuthInterceptors(context);
    },
});
```

`bootNodeApp` does **not** run `beforeStart`. A test that boots the context must
call `installAuthInterceptors(context)` in `beforeAll` (or a fixture) before
dispatching requests; otherwise decorated handlers are unprotected.

#### 4. Plain-HTTP development

The default `__Host-ndigo-session` cookie is `Secure` and cannot be set over
plain HTTP. For localhost only, choose an unprefixed name and read the same name
back:

```typescript
setSessionCookie(route, token, { name: 'ndigo-session', secure: false });
// ...and in the extractor / `me`:
const token = getNodeRequest(route)?.cookies?.['ndigo-session'];
```

Never disable `Secure` outside local development.

### Server-side OIDC session bridge

For a confidential server client, `OIDCSessionBridge` performs the OIDC
authorization-code + PKCE exchange, verifies the ID token through the
fail-closed `OIDCAdapter` (`@ndigo/auth-client`), issues an opaque framework
session in a `SessionStore`, and keeps the provider's refresh token server-side
— the browser receives only the plain opaque session token in an `HttpOnly`
cookie. It implements `AuthAdapter` under the id `'oidc'`, so
`AuthRouteGuard(..., 'oidc')` validates the cookie on protected routes.

```typescript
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
        prompt: 'consent', // providers that gate refresh tokens on consent
        discovery: true,
        // Shared across instances so the redirect callback can land anywhere:
        pendingStore: new LibSQLPendingAuthorizationStore({ url }),
        refreshStore: new LibSQLRefreshTokenStore({ url }),
    },
    sessionStore: sessions,
    // Shared across instances so refresh works on any node:
    refreshTokenVault: new LibSQLOIDCRefreshTokenVault({ url }),
    sessionTTLMs: 30 * 60 * 1000,
});

const authServer = new AuthServer().register(oidc);
```

`@ndigo/redis/oidc` ships the same three seams over Redis:
`RedisPendingAuthorizationStore`, `RedisRefreshTokenStore`, and
`RedisOIDCRefreshTokenVault` (each takes `{ connection, namespace }`). The
libSQL stores share `LibSQLConnectionOptions` and export the exact DDL as
`ndigoOidcStatements()`; the three `ndigo_oidc_*` tables are framework-owned —
keep them out of `db/schema.json`.

Optional `userStore` and `resolvePrincipal` hooks map the verified federated
identity to an application account/principal (fail closed when the account is
missing or disabled); without them the ID-token principal is used directly.
Pass `userStore` when you want live-account revocation to invalidate OIDC
sessions on the next validation.

#### Start, callback, refresh, and logout routes

Declare routes in any controller injected with the bridge (each handler needs
only the shipped platform helpers):

```typescript
import '@tsmetadata/polyfill';
import { OIDCError } from '@ndigo/auth-server';
import type { OIDCSessionBridge } from '@ndigo/auth-server';
import {
    cookieValue,
    getMapping,
    parameters,
    postMapping,
    queryValue,
    requestMapping,
    routeValue,
} from '@ndigo/dispatcher';
import {
    ResponseEntity,
    ResponseStatuses,
    SESSION_COOKIE,
    clearSessionCookie,
    setSessionCookie,
} from '@ndigo/platform-node';
import type { Route } from '@ndigo/router';

// The configured redirect URI (the same value passed to OIDCSessionBridge).
const redirectUri = 'https://app.example.com/login/oidc/callback';

// Configuration-derived path resolver: runs once at boot mapping registration,
// so the callback mounts at the exact redirect path — no catch-all route and no
// hard-coded `/auth/oidc/` prefix. `ndigo inspect` and OpenAPI list the
// effective path (`/login/oidc/callback` here).
const callbackPath = () => new URL(redirectUri).pathname;

@requestMapping('/')
export class OidcController {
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
            // __Host-ndigo-session: HttpOnly, SameSite=Lax, Path=/, Secure.
            setSessionCookie(route, result.token);
            return ResponseEntity.seeOther('/');
        } catch (error) {
            if (error instanceof OIDCError && error.code === 'invalid_state') {
                return new ResponseEntity({ error: 'invalid_state' }, ResponseStatuses.UNAUTHORIZED);
            }
            return new ResponseEntity({ error: 'oidc_exchange_failed' }, ResponseStatuses.UNAUTHORIZED);
        }
    }

    @postMapping('/oidc/refresh')
    @parameters({ token: cookieValue(SESSION_COOKIE), route: routeValue() })
    async refresh(token: string | undefined, route: Route) {
        if (token === undefined) {
            return new ResponseEntity({ error: 'unauthorized' }, ResponseStatuses.UNAUTHORIZED);
        }
        try {
            // Exchanges the server-held provider refresh token and rotates the opaque session.
            const result = await this.#bridge.refresh(token);
            if (result.token !== null) {
                setSessionCookie(route, result.token);
            }
            return { id: result.principal?.id ?? null, expiresAt: result.expiresAt };
        } catch (error) {
            if (error instanceof OIDCError && error.code === 'invalid_token') {
                return new ResponseEntity({ error: 'refresh_failed' }, ResponseStatuses.UNAUTHORIZED);
            }
            throw error;
        }
    }

    @postMapping('/oidc/logout')
    @parameters({ token: cookieValue(SESSION_COOKIE), route: routeValue() })
    async logout(token: string | undefined, route: Route) {
        if (token !== undefined) {
            await this.#bridge.logout(token);
        }
        clearSessionCookie(route);
        return ResponseEntity.ok({ loggedOut: true });
    }
}
```

Protect handlers with `@authenticated` / `@authorized` and install the guard
with adapter id `'oidc'` (the bridge's `validate` checks the opaque session
cookie; no separate credentials adapter is required for OIDC-only apps):

```typescript
import { authenticated } from '@ndigo/auth-core';
import type { SessionStore } from '@ndigo/auth-core';
import type { ApplicationContext } from '@ndigo/context';
import { HANDLER_MAPPING, getMapping, requestMapping } from '@ndigo/dispatcher';
import { AuthRouteGuard } from '@ndigo/auth-server';
import type { AuthServer } from '@ndigo/auth-server';
import { getNodeRequest, NodeSessionRouteHandlerInterceptor, SESSION_COOKIE } from '@ndigo/platform-node';
import type { Route } from '@ndigo/router';

@requestMapping('/account')
export class AccountController {
    @authenticated
    @getMapping('/me')
    me() {
        return { ok: true };
    }
}

export function installOidcGuard(
    context: ApplicationContext,
    authServer: AuthServer,
    sessionStore: SessionStore
): void {
    const mapping = context.getValue(HANDLER_MAPPING);
    mapping.interceptors.push(new NodeSessionRouteHandlerInterceptor(sessionStore));
    const sessionToken = (route: Route): string | null => getNodeRequest(route)?.cookies?.[SESSION_COOKIE] ?? null;
    mapping.interceptors.push(new AuthRouteGuard(authServer, sessionToken, 'oidc', { wwwAuthenticate: null }));
}
```

`OIDCSessionBridge` also forwards `getEndSessionUrl(idTokenHint?, postLogoutRedirectUri?)`
for provider logout redirects. For plain-HTTP local development pass the same
unprefixed cookie name to `setSessionCookie`/`clearSessionCookie` and read it
back in the extractor (`{ name: 'ndigo-session', secure: false }`). The bridge
works with `InMemorySessionStore`/`InMemoryOIDCRefreshTokenVault` for tests and
single-process apps; inject the durable stores above for multi-instance or
restart-tolerant deployments.

### Revoking every credential of a user

`CredentialsAuthAdapter.logoutAll(userId)` deletes all of the account's
opaque sessions and advances its `tokenVersion`, which also invalidates
every outstanding JWT issued for the account. Disabling or deleting the
account revokes without a call (validation consults the live account); the
explicit call is for password changes, lost devices, and admin actions.

```typescript
import { AuthRegistry } from '@ndigo/auth-core';
import { type CredentialsAuthAdapter } from '@ndigo/auth-server';

const credentials = AuthRegistry.getAdapter('credentials') as CredentialsAuthAdapter;
const { sessions, tokenVersion } = await credentials.logoutAll('user-42');
```

### JWT Adapter

`issuer`, `audience`, and `algorithm` are required. HMAC algorithms need a
`secret` of at least 32 bytes; asymmetric algorithms take a PEM `publicKey`
or a `jwksUrl`. With a `userStore` wired, the adapter also issues and rotates
first-party access/refresh tokens (`issueTokens`, `refresh`, `logout`).

```typescript
import { JWTAdapter } from '@ndigo/auth-server';
import { AuthRegistry } from '@ndigo/auth-core';

const adapter = new JWTAdapter({
    issuer: 'https://auth.example.com',
    audience: 'my-app',
    algorithm: 'HS256', // HMAC configs require a >= 32-byte secret
    secret: 'replace-me-with-a-32-byte-minimum-secret',
});

AuthRegistry.register(adapter);
```

## API

The full API is at [`api/`](api/README.md) (generated; run `pnpm doc:api`). Primary exports live in
[`src/index.ts`](src/index.ts).

- **Classes** — `AuthServer`, `AuthRouteGuard`, `JWTAdapter`,
  `OIDCSessionBridge`, `InMemoryOIDCRefreshTokenVault` (and the re-exported
  `OIDCAdapter`, `OIDCError`, `InMemoryPendingAuthorizationStore`,
  `InMemoryRefreshTokenStore`)
- **Context integration** — `AUTH_SERVER`, `PASSWORD_ENCODER`, `SESSION_STORE`,
  `USER_STORE` tokens, the `*Aware` mixins (`AsAuthServerAware`, etc.), and
  `AuthAutoConfiguration` for in-memory defaults.

## Development

```bash
pnpm --filter @ndigo/auth-server build:lib
pnpm --filter @ndigo/auth-server test
```

## See Also

- [@ndigo/auth-core](../ndigo-auth-core/README.md) — Core authentication contracts
- [@ndigo/auth-client](../ndigo-auth-client/README.md) — Client-side authentication and OIDC adapter
- [Browser Authentication & OIDC](../../docs/guides/browser-authentication-and-oidc.md) — browser flow and server callback bridge
- [Persistence & Shared Stores](../../docs/guides/persistence-and-shared-stores.md) — durable OIDC stores on libSQL and Redis

## Contributing

See [CONTRIBUTING.md](../../CONTRIBUTING.md).

## License

[ISC](../../LICENSE)
