/**
 * `ndigo inspect` demo entry point — builds the application manifest without
 * listening on a port (OP: introspection substrate).
 *
 * Boots the same assembly as `src/index.ts` and prints the manifest as pretty
 * JSON, then exits. No HTTP server is started: `run()` builds and refreshes
 * the context; only `server.start()` (which this entry omits) would bind a
 * port. Routes, mappings, and job handlers are derived from the context — the
 * `routeRegistry` entry boot publishes and the `DISPATCHER` entry the Node
 * auto-configuration provides — so the entry only names the configuration
 * classes whose declared keys belong in the manifest.
 */
import 'node:process';
import { ApplicationBuilder } from '@ndigo/boot';
import { getEnv } from '@ndigo/context';
import { inspectApplication } from '@ndigo/inspect';
import { ManagementConfiguration } from './management-configuration';
import { NodeAutoConfiguration } from '@ndigo/platform-node';
import { getLogger } from '@ndigo/log';
import { getErrorMessage } from '@ndigo/util';
import { NodeAppConfiguration } from './node-app-configuration';
import { SecureDocsConfiguration } from './secure-docs-configuration';
import { ServerConfig, SecretsConfig } from './server-config';

const logger = getLogger('ndigo-api:inspect');

async function main() {
    const builder = new ApplicationBuilder([
        NodeAutoConfiguration,
        ManagementConfiguration,
        SecureDocsConfiguration,
        ServerConfig,
        SecretsConfig,
        NodeAppConfiguration,
    ])
        .profiles('dev')
        .properties({ 'server.port': getEnv('PORT') ?? '3000', 'server.name': 'ndigo-api' });

    const context = await builder.run();

    const manifest = inspectApplication({ context, configurationClasses: [ServerConfig, SecretsConfig] });

    const json = `${JSON.stringify(manifest, null, 2)}\n`;
    await new Promise<void>((resolvePromise, rejectPromise) => {
        process.stdout.write(json, 'utf8', (error) => (error ? rejectPromise(error) : resolvePromise()));
    });

    context.close();
}

main().then(
    () => process.exit(0),
    (err) => {
        logger.error(`inspect failed: ${getErrorMessage(err)}`);
        process.exit(1);
    }
);
