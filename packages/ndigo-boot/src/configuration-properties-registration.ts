/**
 * Post-refresh registration of `@configurationProperties` classes: bound
 * entries plus the `@refreshScope` live-rebind listener.
 *
 * This is the pass `Application.run()` performs after refreshing its context;
 * it is exported so test harnesses that refresh a context themselves (e.g.
 * `@ndigo/test`'s `bootNodeApp`) get identical binding and rebind behavior.
 */
import { getScope } from '@ndigo/context';
import type { ConfigurableApplicationContext, ConfigurableEnvironment } from '@ndigo/context';
import { ApplicationRefreshScope, camelCaseName } from './application-refresh-scope';
import { isConfigurationProperties, resolveConfigurationProperties } from './configuration-properties';

/**
 * Auto-registers `@configurationProperties` classes as bound entries and
 * installs the `@refreshScope` live-rebind listener — the post-refresh pass
 * every application boot runs.
 *
 * For each source decorated with `@configurationProperties`, the class is
 * bound from the environment and stored as the context entry named
 * `camelCaseName(class)` (`ServerConfig` → `serverConfig`, `DBConfig` →
 * `dbConfig`); an existing entry of that name is **overwritten** by the bound
 * instance. Sources marked `@refreshScope` additionally rebind on every
 * `environment.refresh()` (`config:refresh` event); unmarked classes keep
 * their boot-time snapshot.
 *
 * @param context - The refreshed application context.
 * @param sources - The classes to consider (non-`@configurationProperties`
 *   sources are ignored).
 * @param refreshScope - The rebind-listener owner; defaults to a scope whose
 *   listeners detach when the context closes.
 *
 * @example
 * ```ts
 * import { registerConfigurationProperties } from '@ndigo/boot';
 * import type { ConfigurableApplicationContext } from '@ndigo/context';
 *
 * class ServerConfig {}
 * class NotificationConfig {}
 * declare const context: ConfigurableApplicationContext;
 * // After refreshing a context yourself (test harnesses):
 * registerConfigurationProperties(context, [ServerConfig, NotificationConfig]);
 * ```
 */
export function registerConfigurationProperties(
    context: ConfigurableApplicationContext,
    sources: readonly Function[],
    refreshScope: ApplicationRefreshScope = new ApplicationRefreshScope()
): void {
    for (const source of sources) {
        if (isConfigurationProperties(source)) {
            const name = camelCaseName(source.name);
            // Structural cast: `source` is a ctor (decorator-verified).
            const { instance } = resolveConfigurationProperties(source as new () => unknown, context);
            context.setValue(name, instance);
        }
    }

    // Live rebind — `@refreshScope` configuration classes re-bind on every
    // environment refresh (`config:refresh` event). Unmarked classes keep the
    // boot-time instance (snapshot identity).
    const refreshScoped = sources.filter(
        (source) => isConfigurationProperties(source) && getScope(source) === 'refresh'
    );
    if (refreshScoped.length > 0) {
        // The context's environment is the configurable one it was built with.
        refreshScope.bind(context.environment as ConfigurableEnvironment, refreshScoped, context);
    }
}
