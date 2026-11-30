/**
 * Builds and prints the application manifest without binding a port —
 * `ndigo inspect` fronts this script.
 */
import 'node:process';
import { getLogger } from '@ndigo/log';
import { inspectApplication } from '@ndigo/inspect';
import { createNodeContext } from '@ndigo/platform-node';
import { getErrorMessage } from '@ndigo/util';
import { OrdersConfiguration } from './orders-configuration';

const logger = getLogger('orders-app:inspect');

async function main() {
    const context = await createNodeContext([OrdersConfiguration]);
    try {
        const manifest = inspectApplication({ context });
        process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
    } finally {
        context.close();
    }
}

main().catch((error) => {
    logger.error(`inspect failed: ${getErrorMessage(error)}`);
    process.exit(1);
});
