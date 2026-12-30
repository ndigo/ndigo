/**
 * `ndigo secrets keygen` — generate a fresh `NDIGO_SECRET_KEY` value.
 */
import { buildCommand } from '@stricli/core';
import { randomBytes } from 'node:crypto';

/** 32 raw bytes = AES-256; base64url matches `AESGCMCipher`'s decoding. */
const KEY_BYTES = 32;

/**
 * The secret-key generation command.
 */
export const secretsKeygenCommand = buildCommand({
    func() {
        // stdout carries the key alone so `export NDIGO_SECRET_KEY=$(ndigo
        // secrets keygen)` works straight from a shell.
        process.stdout.write(`${randomBytes(KEY_BYTES).toString('base64url')}\n`);
    },
    parameters: {
        flags: {},
        positional: { kind: 'tuple', parameters: [] },
    },
    docs: {
        brief: 'Generate a 32-byte AES-256 key for NDIGO_SECRET_KEY',
        fullDescription:
            'Prints a fresh base64url-encoded 32-byte key to stdout — assign it to NDIGO_SECRET_KEY ' +
            '(e.g. `export NDIGO_SECRET_KEY=$(ndigo secrets keygen)`). Rotating the key invalidates every ' +
            'existing {cipher:v1:...} marker until the values are re-encrypted with the new key.',
    },
});
