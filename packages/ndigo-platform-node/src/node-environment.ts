/**
 * Node environment backed by process environment sources.
 */
import { StandardEnvironment } from '@ndigo/context';
import type { ResolverInit } from '@ndigo/context';
import { JSONObject } from '@ndigo/core';

/** Prefix for shell-friendly dotted-key aliases (`NDIGO_PROP_<KEYPATH>`). */
const PROPERTY_ALIAS_PREFIX = 'NDIGO_PROP_';
const aliasSegmentSeparator = /_+([a-z0-9])/gu;

/**
 * Maps a shell-friendly alias (`NDIGO_PROP_STATIC_FILES__HELP_DIR`) to its
 * dotted property key (`staticFiles.helpDir`). `__` separates keypath
 * segments; UPPER_SNAKE/underscore segments camelize, mixed-case segments are
 * kept verbatim. Returns `undefined` for non-aliases and malformed aliases.
 */
function propertyKeyFromEnvironmentAlias(name: string): string | undefined {
    if (!name.startsWith(PROPERTY_ALIAS_PREFIX)) return undefined;
    const suffix = name.slice(PROPERTY_ALIAS_PREFIX.length);
    if (suffix.length === 0) return undefined;
    const segments = suffix.split('__');
    if (segments.some((segment) => segment.length === 0)) return undefined;
    return segments.map(aliasSegmentToKey).join('.');
}

function aliasSegmentToKey(segment: string): string {
    if (segment.includes('_') || segment === segment.toUpperCase()) {
        return segment.toLowerCase().replace(aliasSegmentSeparator, (_match, letter: string) => letter.toUpperCase());
    }
    return segment;
}

/**
 * Captures `process.env` into a plain JSONObject, dropping `undefined` entries
 * (Node deletes a key on `undefined` assignment, so runtime values are always
 * strings; the type layer models them as `string | undefined`). Standard
 * `NDIGO_PROP_*` aliases are also expanded into their dotted keypaths in the
 * same snapshot; an explicit dotted env key wins over an alias.
 */
const snapshotProcessEnv = (): JSONObject => {
    const snapshot: JSONObject = {};
    const aliases: Array<readonly [string, string]> = [];
    for (const [key, value] of Object.entries(process.env)) {
        if (value === undefined) continue;
        snapshot[key] = value;
        const propertyKey = propertyKeyFromEnvironmentAlias(key);
        if (propertyKey !== undefined) aliases.push([propertyKey, value]);
    }
    for (const [propertyKey, value] of aliases) {
        if (!Object.hasOwn(snapshot, propertyKey)) snapshot[propertyKey] = value;
    }
    return snapshot;
};

/**
 * Node.js environment implementation that includes `process.env` as a
 * property source registered under the name `systemEnvironment`.
 *
 * Custom sources passed to the constructor take precedence over
 * `process.env` (they are registered before it).
 *
 * `process.env` is **snapshotted** at construction (spread copy into a plain
 * object): later mutations to `process.env` are invisible to this environment
 * until {@link NodeEnvironment.refresh} is called — the 12-factor contract
 * that sources are replaced, not mutated.
 *
 * Extends `StandardEnvironment` so that DI containers can discriminate between
 * browser and Node environments by class identity (e.g., `instanceof NodeEnvironment`). All other environment behaviour (profiles, property
 * resolution) is inherited.
 *
 * Dotted keys can be overridden from a shell-friendly environment variable
 * using the `NDIGO_PROP_` prefix and `__` between keypath segments:
 * `NDIGO_PROP_NOTIFICATIONS__WEBHOOK_URL` sets `notifications.webhookUrl`,
 * `NDIGO_PROP_STATIC_FILES__HELP_DIR` sets `staticFiles.helpDir`. UPPER_SNAKE
 * segments camelize (`STATIC_FILES` → `staticFiles`); mixed-case segments are
 * kept verbatim. The aliases land in the same `systemEnvironment` source as
 * raw variables, and an explicit dotted key wins over an alias.
 *
 * @example
 * ```ts
 * import { NodeEnvironment } from '@ndigo/platform-node';
 *
 * const environment = new NodeEnvironment([{ 'app.name': 'demo' }]);
 * console.log(environment.getProperty('app.name')); // 'demo'
 *
 * process.env['APP_REGION'] = 'eu-west-1';
 * environment.refresh();
 * console.log(environment.getProperty('APP_REGION')); // 'eu-west-1'
 * ```
 */
export class NodeEnvironment extends StandardEnvironment {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "NodeEnvironment".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object NodeEnvironment]"
     */
    get [Symbol.toStringTag](): string {
        return 'NodeEnvironment';
    }

    /**
     * Creates a Node.js environment.
     *
     * @param propertySources - Custom property sources (higher precedence than `process.env`).
     * @param init - Resolver options (index strategy).
     */
    constructor(propertySources: JSONObject[] = [], init: ResolverInit = {}) {
        super(propertySources, init);
        this.getPropertySources().addLast('systemEnvironment', snapshotProcessEnv());
    }

    /**
     * Re-snapshots `process.env` into the `systemEnvironment` source and
     * refreshes the environment (formal `super.refresh()` — recompute from
     * current sources), keeping the source's position in the
     * precedence order.
     *
     * Call after mutating `process.env` at runtime to make the new values
     * observable through this environment.
     *
     * @returns `this`, for chaining.
     */
    refresh(): this {
        this.getPropertySources().replace('systemEnvironment', snapshotProcessEnv());
        super.refresh();
        return this;
    }
}
