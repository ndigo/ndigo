/**
 * `ndigo secrets encrypt <value> <keyPath>` — encrypt a config value into a
 * `{cipher:v1:...}` marker bound to its property key path.
 */
import { buildCommand } from '@stricli/core';

/**
 * The secret-marker encryption command.
 */
export const secretsEncryptCommand = buildCommand({
    async func(_flags: {}, value: string, keyPath: string) {
        // Loaded on demand so `ndigo` startup stays lean for every other verb.
        const { AESGCMCipher } = await import('@ndigo/platform-node');
        try {
            const cipher = AESGCMCipher.fromEnvironment(process.env);
            process.stdout.write(`${cipher.encrypt(value, keyPath)}\n`);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            process.stderr.write(`ndigo secrets encrypt: ${message}\n`);
            process.exitCode = 1;
        }
    },
    parameters: {
        flags: {},
        positional: {
            kind: 'tuple',
            parameters: [
                {
                    parse: (v: string) => v,
                    brief: 'Plaintext value to encrypt.',
                    placeholder: 'value',
                },
                {
                    parse: (v: string) => v,
                    brief: 'Property key path the value is bound to (AAD), e.g. db.password.',
                    placeholder: 'keyPath',
                },
            ],
        },
    },
    docs: {
        brief: 'Encrypt a value into a {cipher:v1:...} marker for a key path',
        fullDescription:
            'Reads NDIGO_SECRET_KEY from the environment and prints the {cipher:v1:...} marker for the value, ' +
            'bound to keyPath as additional authenticated data (the decryptor must read the value under the ' +
            'same key path). The marker is printed to stdout; a missing or malformed key exits 1 with the ' +
            'reason on stderr.',
    },
});
