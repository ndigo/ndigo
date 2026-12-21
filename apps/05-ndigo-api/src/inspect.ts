/**
 * `ndigo inspect` demo entry point — builds the application manifest without
 * listening on a port (OP: introspection substrate).
 *
 * Boots the same assembly as `src/index.ts` through the build-only preset —
 * same `NodeEnvironment`, config files, and builder wiring, minus the server
 * lifecycle — prints the manifest as pretty JSON and exits. Routes and
 * mappings derive from the context, so the entry names only the configuration
 * classes whose declared keys belong in the manifest.
 */
import 'node:process';
import { getEnv } from '@ndigo/context';
import { inspectApplication } from '@ndigo/inspect';
import { createNodeContext, MultipartLimitsConfig } from '@ndigo/platform-node';
import { getLogger } from '@ndigo/log';
import { getErrorMessage } from '@ndigo/util';
import { ManagementConfiguration } from './management-configuration';
import { SecureDocsConfiguration } from './secure-docs-configuration';
import { NodeAppConfiguration } from './node-app-configuration';
import { ServerConfig, SecretsConfig } from './server-config';

const logger = getLogger('ndigo-api:inspect');

async function main() {
    // `server.port` keeps the serve-path parity for config-derived behavior;
    // nothing binds here.
    const context = await createNodeContext(
        [ManagementConfiguration, SecureDocsConfiguration, ServerConfig, SecretsConfig, NodeAppConfiguration],
        { profiles: ['dev'], properties: { 'server.port': getEnv('PORT') ?? '3000', 'server.name': 'ndigo-api' } }
    );

    try {
        const manifest = inspectApplication({
            context,
            configurationClasses: [ServerConfig, SecretsConfig, MultipartLimitsConfig],
        });
        const json = `${JSON.stringify(manifest, null, 2)}\n`;
        await new Promise<void>((resolvePromise, rejectPromise) => {
            process.stdout.write(json, 'utf8', (error) => (error ? rejectPromise(error) : resolvePromise()));
        });
    } finally {
        context.close();
    }
}

main().then(
    () => process.exit(0),
    (err) => {
        logger.error(`inspect failed: ${getErrorMessage(err)}`);
        process.exit(1);
    }
);
