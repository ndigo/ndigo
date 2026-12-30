/**
 * The `ndigo secrets` route map: key generation and config-secret encryption.
 */
import { buildRouteMap } from '@stricli/core';
import { secretsEncryptCommand } from './encrypt.js';
import { secretsKeygenCommand } from './keygen.js';

/**
 * The secrets route map registered under the root CLI.
 */
export const secretsRouteMap = buildRouteMap({
    routes: {
        keygen: secretsKeygenCommand,
        encrypt: secretsEncryptCommand,
    },
    docs: {
        brief: 'Generate a secret key and encrypt config values (NDIGO_SECRET_KEY)',
    },
});
