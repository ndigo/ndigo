/**
 * The orders app entry: boots the managed server.
 */
import 'node:process';
import { createNodeApplication } from '@ndigo/platform-node';
import { getLogger } from '@ndigo/log';
import { getErrorMessage } from '@ndigo/util';
import { OrdersConfiguration } from './orders-configuration';

const logger = getLogger('orders-app');

async function main() {
    const app = await createNodeApplication([OrdersConfiguration], { port: 4400 });

    logger.info(`listening on http://127.0.0.1:${app.port}`);
}

main().catch((error) => {
    logger.error(`failed to start: ${getErrorMessage(error)}`);
    process.exit(1);
});
