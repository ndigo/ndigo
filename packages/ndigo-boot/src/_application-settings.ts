/**
 * Mutable boot configuration for `Application` — source classes, profile and
 * property inputs, and the wired remote-config source.
 */
import type {
    ConfigurableEnvironment,
    EnvironmentCustomizer,
    RemotePropertySource,
    RemoteSourceOptions,
    SecretDecryptor,
} from '@ndigo/context';
import type { JSONObject } from '@ndigo/core';
import type { EntryProcessor } from '@ndigo/factory';
import type { ZodType } from 'zod';
import type { StandardConfigFileLoader } from './config-file-loader';

/**
 * Holds every value the application configures before and during a run.
 *
 * The public class keeps the builder-facing setters; this record lets the
 * environment, context, and refresh layers read the same state without
 * threading a dozen accessors through each signature.
 */
export class ApplicationSettings {
    readonly sources: Set<Function>;
    profiles: string[] = [];
    environment: ConfigurableEnvironment | null = null;
    name: string | null = null;
    secretDecryptor: SecretDecryptor | null = null;
    configServer: RemoteSourceOptions | null = null;
    configServerSource: RemotePropertySource | null = null;
    properties: JSONObject | null = null;
    defaults: JSONObject | null = null;
    configFileLoader: StandardConfigFileLoader | null = null;
    customizers: EnvironmentCustomizer[] = [];
    entryProcessors: EntryProcessor[] = [];
    schema: ZodType | null = null;

    /**
     * Creates the settings record.
     *
     * @param sources - Source classes registered at construction.
     */
    constructor(sources: Function[]) {
        this.sources = new Set<Function>(sources);
    }
}
