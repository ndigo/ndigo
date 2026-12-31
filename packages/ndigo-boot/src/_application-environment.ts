/**
 * Environment preparation for `Application`: profile activation, config-file
 * loading, property-source precedence, customizers, secret decryption, and
 * the remote config source.
 */
import type { ConfigurableEnvironment } from '@ndigo/context';
import { RemotePropertySource, applyCustomizers, parseCommandLineArgs } from '@ndigo/context';
import type { JSONObject } from '@ndigo/core';
import { getEnv } from '@ndigo/util';
import type { ApplicationSettings } from './_application-settings';
import { warnOnShadowedPropertyOverrides } from './_environment-shadowing';

/**
 * Splits a comma-separated profile list, trimming + dropping empties.
 */
export function splitProfiles(raw: string): string[] {
    return raw
        .split(',')
        .map((profile) => profile.trim())
        .filter((profile) => profile.length > 0);
}

/**
 * Applies the configured active profiles to the environment, in
 * precedence order: CLI `--profiles.active=` \> env
 * `NDIGO_PROFILES_ACTIVE` \> builder `.profiles()`. `profiles.default` /
 * `NDIGO_PROFILES_DEFAULT` set the default set; `profiles.group.*` /
 * `NDIGO_PROFILES_GROUPS` expand group names to members.
 *
 * @param environment - The environment being prepared.
 * @param args - Command-line arguments supplied to the application.
 * @param builderProfiles - Profiles supplied programmatically.
 */
export function configureProfiles(
    environment: ConfigurableEnvironment,
    args: string[],
    builderProfiles: readonly string[]
): void {
    const parsed = parseCommandLineArgs(args);

    // Lower-precedence first: builder (programmatic baseline), then env,
    // then CLI (deployer, most specific). Each later source REPLACES the
    // effective active set — precedence is last-writer-wins per channel.
    let active: string[] | null = null;
    let defaults: string[] | null = null;

    const fromBuilder = builderProfiles;
    if (fromBuilder.length) active = [...fromBuilder];

    const envActive = getEnv('NDIGO_PROFILES_ACTIVE');
    if (envActive) active = splitProfiles(envActive);

    const cli = parsed as Record<string, unknown>;
    const cliProfiles = (parsed as { profiles?: Record<string, unknown> }).profiles;
    const cliActive = typeof cliProfiles?.active === 'string' ? cliProfiles.active : undefined;
    if (cliActive) active = splitProfiles(cliActive);

    if (active) {
        environment.activeProfiles = active;
    }
    // No explicit activation anywhere → defaults may apply (P0 set);
    // the env's own defaultProfiles (if set) are consulted by gates.

    // Defaults as config (profiles.default / NDIGO_PROFILES_DEFAULT).
    const envDefault = getEnv('NDIGO_PROFILES_DEFAULT');
    if (envDefault) defaults = splitProfiles(envDefault);
    const cliDefault = typeof cliProfiles?.default === 'string' ? cliProfiles.default : undefined;
    if (cliDefault) defaults = splitProfiles(cliDefault);
    if (defaults) environment.defaultProfiles = defaults;

    // Profile groups: activating a group activates its members.
    const groups = profileGroups(cli);
    if (groups.size && active) {
        const expanded = new Set<string>();
        for (const profile of active) {
            expanded.add(profile);
            for (const member of groups.get(profile) ?? []) expanded.add(member);
        }
        environment.activeProfiles = [...expanded];
    }
}

/**
 * Reads profile group mappings from env `NDIGO_PROFILES_GROUPS`
 * (comma-separated `name=members` pairs) and CLI
 * `--profiles.group.<name>=…`.
 *
 * Precedence is the same as the active profile channels: env
 * first (deployment baseline), CLI last (most specific), so a CLI group
 * mapping overrides an env one of the same name.
 *
 * @param cli - The parsed CLI arguments.
 * @returns The group name → member-profiles map.
 */
function profileGroups(cli: Record<string, unknown>): Map<string, string[]> {
    const groups = new Map<string, string[]>();
    const envGroups = getEnv('NDIGO_PROFILES_GROUPS');
    if (envGroups) {
        // Pairs are `;`-separated; members within a pair are `,`-separated
        // (`short=dev,test;other=prod`) — a bare `,` is ambiguous as both
        // pair and member separator.
        for (const pair of envGroups.split(';')) {
            const eq = pair.indexOf('=');
            if (eq === -1) continue;
            groups.set(pair.slice(0, eq).trim(), splitProfiles(pair.slice(eq + 1)));
        }
    }
    const cliGroup = (cli as { profiles?: { group?: Record<string, unknown> } }).profiles?.group;
    if (cliGroup) {
        for (const [name, members] of Object.entries(cliGroup)) {
            if (typeof members === 'string') groups.set(name, splitProfiles(members));
        }
    }
    return groups;
}

/**
 * Adds configured property sources to the environment.
 *
 * @param environment - The environment being prepared.
 * @param args - Command-line arguments supplied to the application.
 * @param properties - Property values supplied programmatically.
 */
export function configurePropertySources(
    environment: ConfigurableEnvironment,
    args: string[],
    properties: JSONObject | null
): void {
    const sources = environment.getPropertySources();
    if (properties) {
        // `boot` sits directly BELOW `commandLine` and ABOVE every other
        // source (PrecedenceDoc: commandLine > boot > systemEnvironment >
        // dotenv > application > defaults). `systemEnvironment` registers at
        // platform construction, so insert AHEAD of it; without it, append
        // (boot is then the highest non-CLI source, as nothing above it is
        // present yet — defaults registers at the absolute end).
        if (sources.contains('systemEnvironment')) {
            sources.addBefore('systemEnvironment', 'boot', properties);
        } else {
            sources.addLast('boot', properties);
        }
    }
    const parsed = parseCommandLineArgs(args);
    if (Object.keys(parsed).length) {
        sources.addFirst('commandLine', parsed);
    }
}

/**
 * Prepares the environment used for application startup.
 *
 * @param settings - The application's configured inputs.
 * @param args - Command-line arguments supplied to the application.
 * @param getOrCreateEnvironment - Returns the reused environment or a new one.
 * @param configureEnvironment - Applies profiles, files, and property sources.
 * @returns The prepared environment.
 */
export async function prepareEnvironment(
    settings: ApplicationSettings,
    args: string[],
    getOrCreateEnvironment: () => ConfigurableEnvironment,
    configureEnvironment: (environment: ConfigurableEnvironment, args: string[]) => Promise<void>
): Promise<ConfigurableEnvironment> {
    const env = getOrCreateEnvironment();
    await configureEnvironment(env, args);
    // The `defaults` source is ALWAYS present (empty when unused) at the
    // LOWEST precedence: registered after every other source so
    // the registry order (first = highest) matches PrecedenceDoc exactly —
    // `commandLine > boot > … > application > defaults`. Earlier placement
    // (before files/boot) inverted the chain (defaults outranked builder
    // properties). hardens this with the order-assertion spec.
    if (!env.getPropertySources().contains('defaults')) {
        env.getPropertySources().addLast('defaults', settings.defaults ?? {});
    }
    // Customizers run after the fully-wired environment, before the
    // context reads it; registration order, fail-loud.
    applyCustomizers(env, settings.customizers);
    // At-rest secret decryption: apply after the environment
    // is fully wired (profiles/files/CLI/customizers) so every registered
    // source — including the config-server source in Wave 3 — is covered.
    // {cipher:...} markers resolve to plaintext for binding and lookups.
    if (settings.secretDecryptor) {
        env.applySecretDecryptor(settings.secretDecryptor);
    }
    // Remote config source: fetch-once (and optionally poll)
    // a JSON document into the `configServer` slot. Runs AFTER customizers
    // and the secret decryptor so remote values are covered by both — the
    // "remote values decrypt too" decision (owner-confirmed 2026-09-25).
    // `optional: false` failures fail boot here, before a context exists.
    if (settings.configServer) {
        settings.configServerSource = new RemotePropertySource(env, settings.configServer);
        await settings.configServerSource.load();
    }
    // Warn after every source is in place: a partial top-level object from a
    // higher source (common with dotted env aliases/CLI keys) silently hides
    // sibling keys in lower sources.
    warnOnShadowedPropertyOverrides(env);
    return env;
}
