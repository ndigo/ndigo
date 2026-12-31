/**
 * Environment-variable contract for the remote config source: reads the
 * `NDIGO_CONFIG_SERVER_*` variables into `RemoteSourceInit` options for
 * `ApplicationBuilder.configServer(...)`.
 */
import type { RemoteSourceInit, RemoteSourceScheduler } from '@ndigo/context';
import { IllegalStateError } from '@ndigo/core';
import { getEnv } from '@ndigo/util';

/**
 * The environment variable names read by
 * {@link configServerFromEnvironment}.
 *
 * @example
 * ```ts
 * console.log(CONFIG_SERVER_ENV.url); // 'NDIGO_CONFIG_SERVER_URL'
 * ```
 */
export const CONFIG_SERVER_ENV = {
    /** Remote config document URL; unset (or blank) means "no config server". */
    url: 'NDIGO_CONFIG_SERVER_URL',
    /** Poll interval in milliseconds; `0`/unset = fetch once at boot, no polling. */
    pollMs: 'NDIGO_CONFIG_SERVER_POLL_MS',
    /** `'true'` (default) or `'false'` — `'false'` fails boot when the first fetch fails. */
    optional: 'NDIGO_CONFIG_SERVER_OPTIONAL',
    /** Per-fetch timeout in milliseconds (positive integer; default `10_000`). */
    timeoutMs: 'NDIGO_CONFIG_SERVER_TIMEOUT_MS',
    /** Bearer token shorthand — sets `Authorization: Bearer <token>`. */
    token: 'NDIGO_CONFIG_SERVER_TOKEN',
    /** Literal `Authorization` header value for non-Bearer schemes. */
    authorization: 'NDIGO_CONFIG_SERVER_AUTHORIZATION',
} as const;

/**
 * Explicit seams and inputs for {@link configServerFromEnvironment}. The
 * environment variables carry everything deployable; these fields cover
 * values that are not environment-shaped (`fetch`, `scheduler`) plus an
 * explicit env record for tests.
 *
 * @example
 * ```ts
 * const options: ConfigServerFromEnvironmentOptions = {
 *     env: { NDIGO_CONFIG_SERVER_URL: 'http://127.0.0.1:8080/config.json' },
 *     fetch: globalThis.fetch,
 * };
 * ```
 */
export interface ConfigServerFromEnvironmentOptions {
    /**
     * Environment record to read. Defaults to the process environment (via
     * `getEnv`, safe without a `process` global).
     */
    env?: Readonly<Record<string, string | undefined>>;
    /**
     * Extra static headers, merged after the env-derived `Authorization`
     * header — an explicit header wins on a name collision.
     */
    headers?: Record<string, string>;
    /**
     * Fetch seam forwarded to `RemoteSourceInit.fetch` (local HTTP stubs /
     * non-fetch runtimes). Passing a fetch — even `globalThis.fetch` — skips
     * the `https:` scheme check, which is how a test targets a local
     * `http://127.0.0.1` stub.
     */
    fetch?: typeof globalThis.fetch;
    /** Poll scheduler seam forwarded to `RemoteSourceInit.scheduler`. */
    scheduler?: RemoteSourceScheduler;
}

/**
 * Reads the documented `NDIGO_CONFIG_SERVER_*` environment contract into
 * options for `ApplicationBuilder.configServer(...)` (or
 * `ApplicationBuilder.configServerFromEnvironment(...)`).
 *
 * | Variable | Meaning |
 * | :--- | :--- |
 * | `NDIGO_CONFIG_SERVER_URL` | Remote JSON URL. Unset/blank → returns `null` (no config server configured). |
 * | `NDIGO_CONFIG_SERVER_POLL_MS` | Poll interval (non-negative integer; `0`/unset = fetch once). |
 * | `NDIGO_CONFIG_SERVER_OPTIONAL` | `'true'` (default) or `'false'` — `'false'` fails boot on the first fetch failure. |
 * | `NDIGO_CONFIG_SERVER_TIMEOUT_MS` | Per-fetch timeout (positive integer; default `10_000`). |
 * | `NDIGO_CONFIG_SERVER_TOKEN` | Bearer token — sets `Authorization: Bearer <token>`. |
 * | `NDIGO_CONFIG_SERVER_AUTHORIZATION` | Literal `Authorization` header (non-Bearer schemes). |
 *
 * `TOKEN` and `AUTHORIZATION` are mutually exclusive; setting both fails
 * loud rather than guessing. Malformed numbers or an invalid `OPTIONAL`
 * value throw an `IllegalStateError` naming the variable. Blank/whitespace
 * values count as unset.
 *
 * @param options - Explicit seams (`fetch`, `scheduler`, extra `headers`) and
 *   an optional env record (tests).
 * @returns The `RemoteSourceInit` options, or `null` when the URL is unset.
 * @throws When a variable is malformed, or `TOKEN` and `AUTHORIZATION` are
 *   both set.
 *
 * @example
 * ```ts
 * import { ApplicationBuilder, configServerFromEnvironment } from '@ndigo/boot';
 *
 * class AppConfig {}
 * const builder = new ApplicationBuilder([AppConfig]);
 * const configServer = configServerFromEnvironment();
 * if (configServer) builder.configServer(configServer);
 * ```
 */
export function configServerFromEnvironment(options: ConfigServerFromEnvironmentOptions = {}): RemoteSourceInit | null {
    const env = options.env;
    const read = (name: string): string | undefined => {
        const raw = env === undefined ? getEnv(name) : env[name];
        const trimmed = raw?.trim();
        return trimmed === undefined || trimmed === '' ? undefined : trimmed;
    };

    const url = read(CONFIG_SERVER_ENV.url);
    if (url === undefined) {
        return null;
    }

    const pollRaw = read(CONFIG_SERVER_ENV.pollMs);
    const timeoutRaw = read(CONFIG_SERVER_ENV.timeoutMs);
    const optionalRaw = read(CONFIG_SERVER_ENV.optional);
    const token = read(CONFIG_SERVER_ENV.token);
    const authorization = read(CONFIG_SERVER_ENV.authorization);

    if (token !== undefined && authorization !== undefined) {
        throw new IllegalStateError(
            `${CONFIG_SERVER_ENV.token} and ${CONFIG_SERVER_ENV.authorization} are mutually exclusive — ` +
                'set the bearer token or the literal Authorization header, not both'
        );
    }

    const pollMs = parseInteger(CONFIG_SERVER_ENV.pollMs, pollRaw, 0);
    const fetchTimeoutMs = parseInteger(CONFIG_SERVER_ENV.timeoutMs, timeoutRaw, 1);
    let optional: boolean | undefined;
    if (optionalRaw !== undefined) {
        const normalized = optionalRaw.toLowerCase();
        if (normalized === 'true') {
            optional = true;
        } else if (normalized === 'false') {
            optional = false;
        } else {
            throw new IllegalStateError(
                `${CONFIG_SERVER_ENV.optional} must be "true" or "false"; got "${optionalRaw}"`
            );
        }
    }

    const headers: Record<string, string> = {};
    if (token !== undefined) headers.Authorization = `Bearer ${token}`;
    else if (authorization !== undefined) headers.Authorization = authorization;
    if (options.headers !== undefined) {
        for (const [name, value] of Object.entries(options.headers)) {
            headers[name] = value;
        }
    }

    const init: RemoteSourceInit = { url };
    if (pollMs !== undefined) init.pollMs = pollMs;
    if (optional !== undefined) init.optional = optional;
    if (fetchTimeoutMs !== undefined) init.fetchTimeoutMs = fetchTimeoutMs;
    if (Object.keys(headers).length > 0) init.headers = headers;
    if (options.fetch !== undefined) init.fetch = options.fetch;
    if (options.scheduler !== undefined) init.scheduler = options.scheduler;
    return init;
}

/**
 * Parses a non-negative/positive integer env value, throwing a named error
 * when malformed. Blank values are already normalized to `undefined`.
 */
function parseInteger(name: string, raw: string | undefined, minimum: number): number | undefined {
    if (raw === undefined) {
        return undefined;
    }
    const value = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < minimum) {
        const requirement = minimum > 0 ? `an integer >= ${minimum}` : 'a non-negative integer';
        throw new IllegalStateError(`${name} must be ${requirement}; got "${raw}"`);
    }
    return value;
}
