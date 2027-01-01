/**
 * MCP Apps UI resources: a `ui://` document served as
 * `text/html;profile=mcp-app` and linked to tools via
 * `_meta.ui.resourceUri`.
 *
 * The shapes follow SEP-1865 (`specification/2026-01-26/apps.mdx`): tool
 * metadata carries `resourceUri` and `visibility`; resource metadata carries
 * `csp`, the `permissions` object map, `prefersBorder`, and `domain`.
 *
 * The helper produces one self-contained HTML document (CSS and module script
 * inlined) — the `vite-plugin-singlefile` shape. The host renders it in a
 * sandboxed iframe and enforces the declared CSP; this module never emits a
 * wildcard origin.
 */

/** The MCP Apps HTML resource media type. */
export const MCP_APP_MIME_TYPE = 'text/html;profile=mcp-app';

/**
 * Tool visibility inside an MCP App.
 *
 * @example
 * ```ts
 * const visibility: UIVisibility = 'model';
 * ```
 */
export type UIVisibility = 'model' | 'app';

/**
 * A browser capability requested by an MCP App resource.
 *
 * The spec models each permission as an empty object (`{ clipboardWrite: {} }`),
 * not a string list.
 *
 * @example
 * ```ts
 * const permission: UIPermission = {};
 * ```
 */
export type UIPermission = Readonly<Record<string, never>>;

/**
 * Domains the host adds to the app's Content-Security-Policy.
 *
 * @example
 * ```ts
 * const csp: UICSPConfig = { connectDomains: ['https://app.example.com'] };
 * ```
 */
export interface UICSPConfig {
    /** `connect-src` targets (fetch, XHR, WebSocket). */
    readonly connectDomains?: readonly string[];
    /** `script-src` / `style-src` / `img-src` / `font-src` / `media-src` targets. */
    readonly resourceDomains?: readonly string[];
    /** `frame-src` targets (nested iframes). */
    readonly frameDomains?: readonly string[];
    /** `base-uri` targets. */
    readonly baseUriDomains?: readonly string[];
}

/**
 * Sandbox permissions requested by an MCP App resource (SEP-1865
 * `McpUiResourcePermissions`).
 *
 * @example
 * ```ts
 * const permissions: UIResourcePermissions = { clipboardWrite: {} };
 * ```
 */
export interface UIResourcePermissions {
    /** Request camera access. */
    readonly camera?: UIPermission;
    /** Request microphone access. */
    readonly microphone?: UIPermission;
    /** Request geolocation access. */
    readonly geolocation?: UIPermission;
    /** Request clipboard write access. */
    readonly clipboardWrite?: UIPermission;
}

/**
 * Resource-side `_meta.ui` metadata for an MCP App document
 * (`McpUiResourceMeta`). Carried on `resources/list` and `resources/read`;
 * `visibility` belongs on tool metadata instead.
 *
 * @example
 * ```ts
 * const metadata: UIResourceMetadata = { csp: { connectDomains: ['https://api.example.com'] } };
 * ```
 */
export interface UIResourceMetadata {
    /** External domains the host should allow. */
    readonly csp?: UICSPConfig;
    /** Browser capabilities the app requests, as an object map (`{ clipboardWrite: {} }`). */
    readonly permissions?: UIResourcePermissions;
    /** Ask the host to draw a border. */
    readonly prefersBorder?: boolean;
    /** Request a dedicated sandbox origin (host-dependent). */
    readonly domain?: string;
}

/**
 * Tool-side `_meta.ui` metadata linking a tool to a UI resource
 * (`McpUiToolMeta`).
 *
 * @example
 * ```ts
 * const metadata: UIToolMetadata = { resourceUri: 'ui://panel', visibility: ['model', 'app'] };
 * ```
 */
export interface UIToolMetadata {
    /** The `ui://` resource the host renders. */
    readonly resourceUri: string;
    /** Who may call the tool; omitted means the host's default (`['model', 'app']`). */
    readonly visibility?: readonly UIVisibility[];
}

/**
 * A `ui://` resource with its self-contained HTML.
 *
 * @example
 * ```ts
 * const resource: UIResource = {
 *     uri: 'ui://panel',
 *     name: 'Panel',
 *     html: '<!doctype html><html></html>',
 * };
 * ```
 */
export interface UIResource {
    /** Resource URI (`ui://…`). */
    readonly uri: string;
    /** Human-readable resource name. */
    readonly name: string;
    /** Optional description shown by the host. */
    readonly description?: string;
    /** The complete HTML document. */
    readonly html: string;
    /** Resource presentation metadata (`_meta.ui`), when declared. */
    readonly ui?: UIResourceMetadata;
}

/**
 * Inputs for {@link createUiResource}.
 *
 * @example
 * ```ts
 * const input: UIResourceInput = { uri: 'ui://panel', name: 'Panel', body: '<main></main>' };
 * ```
 */
export interface UIResourceInput {
    /** Resource URI (`ui://…`, e.g. `ui://weather-server/dashboard`). */
    readonly uri: string;
    /** Resource name. */
    readonly name: string;
    /** Optional description. */
    readonly description?: string;
    /** Document title (escaped). */
    readonly title?: string;
    /**
     * Markup inserted inside `<body>`. Escaped by default; set
     * {@link trustedMarkup} to `true` only for markup that the application owns.
     */
    readonly body: string;
    /** Opt in to rendering `body` verbatim. */
    readonly trustedMarkup?: boolean;
    /** CSS inlined in a `<style>` element. */
    readonly css?: string;
    /** JavaScript inlined in a `<script>` element. */
    readonly script?: string;
    /** Script type (default `module`). */
    readonly scriptType?: 'module' | 'classic';
    /** Document language (default `en`). */
    readonly lang?: string;
    /** Content-Security-Policy domains declared to the host. */
    readonly csp?: UICSPConfig;
    /**
     * Requested browser capabilities as the spec's object map, for example
     * `{ clipboardWrite: {} }`. Unknown keys are rejected.
     */
    readonly permissions?: UIResourcePermissions;
    /** Ask the host for a border. */
    readonly prefersBorder?: boolean;
    /** Requested sandbox domain (host name; no wildcard or URL syntax). */
    readonly domain?: string;
}

/**
 * Builds one self-contained MCP App document.
 *
 * @param input - Markup, inlined assets, and presentation metadata.
 * @returns The resource served by `resources/read`.
 * @throws When the URI is not a `ui://` resource URI, inlined CSS/JS would
 *   break out of its element, or resource metadata is invalid.
 *
 * @example
 * ```ts
 * const resource = createUiResource({
 *     uri: 'ui://weather-server/dashboard',
 *     name: 'Weather',
 *     body: '<main id="app"></main>',
 *     trustedMarkup: true,
 *     permissions: { clipboardWrite: {} },
 * });
 * ```
 */
export function createUiResource(input: UIResourceInput): UIResource {
    validateUiUri(input.uri);
    if (input.css !== undefined && /<\s*\/\s*style/iu.test(input.css)) {
        throw new TypeError(`createUiResource css for '${input.uri}' must not close its <style> element.`);
    }
    if (input.script !== undefined && /<\s*\/\s*script/iu.test(input.script)) {
        throw new TypeError(`createUiResource script for '${input.uri}' must not close its <script> element.`);
    }
    if (input.scriptType !== undefined && input.scriptType !== 'module' && input.scriptType !== 'classic') {
        throw new TypeError(
            `createUiResource scriptType for '${input.uri}' must be 'module' or 'classic' — received '${String(
                input.scriptType
            )}'.`
        );
    }
    for (const [key, domains] of Object.entries(input.csp ?? {})) {
        if (domains === undefined) continue;
        for (const domain of domains) validateCspDomain(input.uri, key, domain);
    }
    if (input.permissions !== undefined) validatePermissions(input.uri, input.permissions);
    if (input.domain !== undefined) validateDomain(input.uri, input.domain);
    const title = escapeHtml(input.title ?? input.name);
    const style = input.css === undefined ? '' : `        <style>\n${input.css}\n        </style>\n`;
    const script =
        input.script === undefined
            ? ''
            : `        <script type="${input.scriptType ?? 'module'}">\n${input.script}\n        </script>\n`;
    const html = `<!doctype html>
<html lang="${escapeHtml(input.lang ?? 'en')}">
    <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <title>${title}</title>
${style}    </head>
    <body>
${input.trustedMarkup === true ? input.body : escapeHtml(input.body)}
${script}    </body>
</html>
`;
    const ui: UIResourceMetadata = {
        ...(input.csp === undefined ? {} : { csp: input.csp }),
        ...(input.permissions === undefined ? {} : { permissions: input.permissions }),
        ...(input.prefersBorder === undefined ? {} : { prefersBorder: input.prefersBorder }),
        ...(input.domain === undefined ? {} : { domain: input.domain }),
    };
    return {
        uri: input.uri,
        name: input.name,
        ...(input.description === undefined ? {} : { description: input.description }),
        html,
        ...(Object.keys(ui).length === 0 ? {} : { ui }),
    };
}

function validateUiUri(uri: string): void {
    // oxlint-disable-next-line eslint/no-control-regex -- allowlist guard for control characters.
    if (!uri.startsWith('ui://') || uri.length === 'ui://'.length || /[\s\u0000-\u001F\u007F]/u.test(uri)) {
        throw new TypeError(`createUiResource uri must be a ui:// resource URI — received '${String(uri)}'.`);
    }
}

function escapeHtml(value: string): string {
    return value.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;').replace(/"/gu, '&quot;');
}

const CSP_PROTOCOLS: Record<string, true> = {
    'https:': true,
    'http:': true,
    'wss:': true,
    'ws:': true,
};

const PERMISSION_KEYS: Record<string, true> = {
    camera: true,
    microphone: true,
    geolocation: true,
    clipboardWrite: true,
};

function validateCspDomain(uri: string, key: string, domain: string): void {
    if (typeof domain !== 'string') {
        throw new TypeError(`createUiResource csp.${key} for '${uri}' must be a valid URL.`);
    }
    // Check unsafe characters before URL parsing: `new URL()` rejects spaces
    // with a generic parse failure, hiding the semicolon/CSP-injection case.
    // oxlint-disable-next-line eslint/no-control-regex -- allowlist guard for control characters.
    if (/\s|;|[\u0000-\u001F\u007F]/u.test(domain)) {
        throw new TypeError(`createUiResource csp.${key} for '${uri}' contains unsafe characters.`);
    }
    let parsed: URL;
    try {
        parsed = new URL(domain);
    } catch {
        throw new TypeError(`createUiResource csp.${key} for '${uri}' must be a valid URL.`);
    }
    if (CSP_PROTOCOLS[parsed.protocol] === undefined) {
        throw new TypeError(`createUiResource csp.${key} for '${uri}' must use http, https, ws, or wss.`);
    }
    if (parsed.username !== '' || parsed.password !== '' || parsed.search !== '' || parsed.hash !== '') {
        throw new TypeError(
            `createUiResource csp.${key} for '${uri}' must be an origin without credentials, query, or fragment.`
        );
    }
    if (parsed.pathname !== '/' && parsed.pathname !== '') {
        throw new TypeError(`createUiResource csp.${key} for '${uri}' must be an origin without a path.`);
    }
}

function validatePermissions(uri: string, permissions: UIResourcePermissions): void {
    if (typeof permissions !== 'object' || permissions === null || Array.isArray(permissions)) {
        throw new TypeError(
            `createUiResource permissions for '${uri}' must be an object map such as { clipboardWrite: {} }.`
        );
    }
    for (const [key, value] of Object.entries(permissions as Record<string, unknown>)) {
        if (PERMISSION_KEYS[key] === undefined) {
            throw new TypeError(
                `createUiResource permissions for '${uri}' has unsupported permission '${key}' — ` +
                    'allowed: camera, microphone, geolocation, clipboardWrite.'
            );
        }
        if (typeof value !== 'object' || value === null || Array.isArray(value) || Object.keys(value).length > 0) {
            throw new TypeError(
                `createUiResource permissions.${key} for '${uri}' must be an empty object — received '${String(value)}'.`
            );
        }
    }
}

function validateDomain(uri: string, domain: string): void {
    // oxlint-disable-next-line eslint/no-control-regex -- allowlist guard for control characters.
    if (typeof domain !== 'string' || domain.length === 0 || /[*\s/\\?#@;]|[\u0000-\u001F\u007F]/u.test(domain)) {
        throw new TypeError(
            `createUiResource domain for '${uri}' must be a host name without wildcards, whitespace, or URL syntax — ` +
                `received '${String(domain)}'.`
        );
    }
}
