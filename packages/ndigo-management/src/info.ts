/**
 * Info contributors and the registry that assembles the `/info` document.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getLogger } from '@ndigo/log';
import { getErrorMessage } from '@ndigo/util';
import { z } from 'zod';

/**
 * A document fragment served by `/info`.
 *
 * Contributors own their top-level keys; the registry merges every
 * contributor's fragment into one document.
 *
 * @example
 * ```ts
 * const document: InfoDocument = { runtime: { node: 'v26.0.0' } };
 * ```
 */
export type InfoDocument = Record<string, unknown>;

/**
 * Contributes one or more top-level groups to the `/info` document.
 *
 * A contributor runs on every request, so it must return metadata only —
 * never secrets, environment values, or live credentials. Returning
 * `undefined` omits the contributor for that request.
 *
 * @example
 * ```ts
 * const contributor: InfoContributor = {
 *     name: 'service',
 *     contribute: () => ({ service: { version: '1.2.3' } }),
 * };
 * ```
 */
export interface InfoContributor {
    /** The stable contributor name; re-registering replaces by name. */
    readonly name: string;
    /**
     * Builds the contributor's document fragment.
     *
     * @returns The fragment, or `undefined` to omit it.
     */
    contribute(): InfoDocument | undefined | Promise<InfoDocument | undefined>;
}

const infoLogger = getLogger('ndigo-management:info');

/**
 * Collects {@link InfoContributor} fragments into the `/info` document.
 *
 * Contributors run concurrently and their fragments merge at the root in
 * registration order; a later contributor wins when two contribute the same
 * top-level key. A contributor that throws is omitted (and logged) so one
 * broken metadata source never takes the endpoint down. Replacing a
 * contributor keeps its position.
 *
 * @example
 * ```ts
 * import { InfoRegistry } from '@ndigo/management';
 *
 * const registry = new InfoRegistry();
 * registry.register({ name: 'service', contribute: () => ({ service: { version: '1.2.3' } }) });
 * const document = await registry.collect();
 *
 * console.log(document.service); // { version: '1.2.3' }
 * ```
 */
export class InfoRegistry {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "InfoRegistry".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object InfoRegistry]"
     */
    get [Symbol.toStringTag](): string {
        return 'InfoRegistry';
    }

    readonly #contributors = new Map<string, InfoContributor>();

    /**
     * Registers (or replaces) a contributor by name.
     *
     * @param contributor - The contributor to register.
     * @returns This registry.
     */
    register(contributor: InfoContributor): this {
        this.#contributors.set(contributor.name, contributor);
        return this;
    }

    /**
     * Removes a contributor by name.
     *
     * @param name - The contributor name.
     * @returns `true` when a contributor was removed.
     */
    unregister(name: string): boolean {
        return this.#contributors.delete(name);
    }

    /**
     * The registered contributor names in registration order.
     */
    get names(): readonly string[] {
        return Object.freeze(Array.from(this.#contributors.keys()));
    }

    /**
     * Runs every registered contributor and merges the fragments.
     *
     * @returns The merged `/info` document.
     */
    async collect(): Promise<InfoDocument> {
        const contributions = await Promise.all(
            Array.from(this.#contributors, async ([name, contributor]): Promise<InfoDocument | undefined> => {
                try {
                    return await contributor.contribute();
                } catch (error) {
                    infoLogger.warn(`info contributor '${name}' failed: ${getErrorMessage(error)}`);
                    return undefined;
                }
            })
        );
        const document: InfoDocument = {};
        for (const contribution of contributions) {
            if (contribution !== undefined) {
                Object.assign(document, contribution);
            }
        }
        return document;
    }
}

/**
 * Serves Node runtime facts: the engine version and the host architecture.
 *
 * Deliberately limited to values the process already exposes as constants —
 * no environment variables, paths, or configuration values.
 *
 * @internal Package-internal: wired by `ManagementAutoConfiguration`.
 *
 * @example
 * ```ts
 * const document = new RuntimeInfoContributor().contribute();
 *
 * console.log(document); // { runtime: { node: 'v26.0.0', platform: 'linux', arch: 'x64' } }
 * ```
 */
export class RuntimeInfoContributor implements InfoContributor {
    /** The stable contributor name. */
    readonly name = 'runtime';

    /**
     * Builds the `runtime` group.
     *
     * @returns `{ runtime: { node, platform, arch } }`.
     */
    contribute(): InfoDocument {
        return {
            runtime: {
                node: process.version,
                platform: process.platform,
                arch: process.arch,
            },
        };
    }
}

/**
 * Serves the framework package's own name and version.
 *
 * @internal Package-internal: wired by `ManagementAutoConfiguration`.
 *
 * @example
 * ```ts
 * const document = new FrameworkInfoContributor().contribute();
 *
 * console.log(document.framework.name); // '@ndigo/management'
 * ```
 */
export class FrameworkInfoContributor implements InfoContributor {
    /** The stable contributor name. */
    readonly name = 'framework';

    #version: string | undefined;

    /**
     * Builds the `framework` group.
     *
     * @returns `{ framework: { name: '@ndigo/management', version } }`.
     */
    contribute(): InfoDocument {
        return { framework: { name: '@ndigo/management', version: this.#readVersion() } };
    }

    /** Reads the package manifest lazily; a missing manifest degrades to `'unknown'`. */
    #readVersion(): string {
        if (this.#version !== undefined) {
            return this.#version;
        }
        try {
            const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
                version?: unknown;
            };
            this.#version = typeof manifest.version === 'string' ? manifest.version : 'unknown';
        } catch {
            this.#version = 'unknown';
        }
        return this.#version;
    }
}

/**
 * Schema for the optional `build-info.json` document. Unknown keys are
 * stripped by the projection, so only the declared metadata reaches the wire.
 */
const buildInfoShape = z.object({
    app: z
        .object({
            name: z.string().optional(),
            version: z.string().optional(),
        })
        .optional(),
    git: z
        .object({
            commit: z.string().optional(),
            branch: z.string().optional(),
            tag: z.string().optional(),
            dirty: z.boolean().optional(),
        })
        .optional(),
    builtAt: z.string().optional(),
});

/**
 * Serves application build metadata from an optional JSON document.
 *
 * The file is read once and cached; a missing, malformed, or empty file
 * omits the groups. Only `app.{name,version}`, `git.{commit,branch,tag,dirty}`
 * and `builtAt` are projected — any other key in the file is discarded, so a
 * build file cannot accidentally publish its full environment.
 *
 * @internal Package-internal: wired by `ManagementAutoConfiguration`.
 *
 * @example
 * ```json
 * {
 *     "app": { "name": "ndigo-api", "version": "1.2.3" },
 *     "git": { "commit": "abc123", "branch": "main", "tag": "v1.2.3", "dirty": false },
 *     "builtAt": "2026-12-08T00:00:00.000Z"
 * }
 * ```
 */
export class BuildInfoContributor implements InfoContributor {
    /** The stable contributor name. */
    readonly name = 'build';

    readonly #path: string;
    #loaded = false;
    #document: InfoDocument | undefined;

    /**
     * Creates the build-info contributor.
     *
     * @param path - The build-info document path (resolved against `process.cwd()`).
     */
    constructor(path = 'build-info.json') {
        this.#path = resolve(path);
    }

    /**
     * Builds the build groups from the cached document.
     *
     * @returns `{ app?, git?, builtAt? }`, or `undefined` when absent.
     */
    contribute(): InfoDocument | undefined {
        if (!this.#loaded) {
            this.#loaded = true;
            this.#document = this.#read();
        }
        return this.#document;
    }

    /** Reads and projects the build-info file; any failure omits it. */
    #read(): InfoDocument | undefined {
        let raw: unknown;
        try {
            raw = JSON.parse(readFileSync(this.#path, 'utf8'));
        } catch {
            return undefined;
        }
        const parsed = buildInfoShape.safeParse(raw);
        if (!parsed.success) {
            return undefined;
        }
        const document: InfoDocument = {};
        if (parsed.data.app !== undefined && Object.keys(parsed.data.app).length > 0) {
            document.app = parsed.data.app;
        }
        if (parsed.data.git !== undefined && Object.keys(parsed.data.git).length > 0) {
            document.git = parsed.data.git;
        }
        if (parsed.data.builtAt !== undefined) {
            document.builtAt = parsed.data.builtAt;
        }
        return Object.keys(document).length === 0 ? undefined : document;
    }
}
