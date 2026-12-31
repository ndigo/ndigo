/**
 * View that serves static files from the filesystem.
 */
import type { Route } from '@ndigo/router';
import type { ViewTarget } from '@ndigo/view';
import { StaticResourceHandler, type StaticHandlerInit } from './static-resource-handler';

/**
 * Options for {@link StaticFileView}: the handler options plus the URL mount
 * prefix stripped from `route.path` before resolving a file.
 */
export interface StaticFileViewInit extends StaticHandlerInit {
    /**
     * URL path prefix the view is mounted at (e.g. `'/downloads'` for
     * `@getMapping('/downloads/{*file}')`). The prefix is removed from
     * `route.path` before resolution, leaving the file relative to the base
     * directory. Default: none — the whole request path is resolved under the
     * base directory.
     */
    mountPath?: string;
}

/**
 * Serve a static file from a base directory for a matching request path.
 *
 * Delegates every HTTP concern (conditional GET, Range, cache headers,
 * precompressed variants, directory modes) to {@link StaticResourceHandler}.
 * The handler writes the Node response directly, so `render`'s target is
 * optional and ignored; problem documents use the route's real request path.
 *
 * @example
 * ```ts
 * import { mkdtemp, writeFile } from 'node:fs/promises';
 * import { IncomingMessage, ServerResponse } from 'node:http';
 * import { Socket } from 'node:net';
 * import { tmpdir } from 'node:os';
 * import { join } from 'node:path';
 * import { NODE_RESPONSE_ATTRIBUTE, StaticFileView } from '@ndigo/platform-node';
 * import { PathRoute } from '@ndigo/router';
 * const dir = await mkdtemp(join(tmpdir(), 'ndigo-'));
 * await writeFile(join(dir, 'index.html'), '<h1>Hello</h1>');
 * const res = new ServerResponse(new IncomingMessage(new Socket()));
 * const route = new PathRoute('/index.html');
 * route.method = 'GET';
 * route.attributes[NODE_RESPONSE_ATTRIBUTE] = res;
 * await new StaticFileView(dir).render(null, route);
 * console.log(res.statusCode); // 200
 * ```
 */
export class StaticFileView {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "StaticFileView".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object StaticFileView]"
     */
    get [Symbol.toStringTag](): string {
        return 'StaticFileView';
    }

    readonly #handler: StaticResourceHandler;
    readonly #mountPath: string;

    /**
     * Creates the static file view.
     *
     * @param basePath - The directory to serve files from.
     * @param init - Static handler options plus an optional `mountPath`.
     */
    constructor(basePath: string, init: StaticFileViewInit = {}) {
        const { mountPath, ...handlerInit } = init;
        this.#handler = new StaticResourceHandler(basePath, handlerInit);
        this.#mountPath = normalizeMountPath(mountPath);
    }

    /**
     * Render a file to the response.
     *
     * @param _model - Unused.
     * @param route - The current route; `route.path` minus `mountPath` selects the file.
     * @param _target - Optional and ignored — the handler writes the response directly.
     * @returns A promise that resolves once written.
     */
    async render(_model: unknown, route: Route, _target?: ViewTarget): Promise<void> {
        const requestPath = route.path ?? '/';
        const relativePath = this.#mountPath === '' ? requestPath : stripMountPath(requestPath, this.#mountPath);
        await this.#handler.handle(route, relativePath);
    }
}

function normalizeMountPath(mountPath: string | undefined): string {
    const trimmed = mountPath?.trim() ?? '';
    if (trimmed === '' || trimmed === '/') return '';
    const prefixed = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
    return prefixed.replace(/\/+$/u, '');
}

function stripMountPath(requestPath: string, mountPath: string): string {
    if (requestPath === mountPath) return '/';
    if (requestPath.startsWith(`${mountPath}/`)) return requestPath.slice(mountPath.length);
    return requestPath;
}
