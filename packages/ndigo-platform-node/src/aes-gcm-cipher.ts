/**
 * AES-256-GCM cipher backend for at-rest config secrets.
 *
 * Marker format: `{cipher:v1:<base64url(iv | tag | ct)>}` — 12-byte IV,
 * 16-byte tag, plaintext ciphertext, AES-256-GCM. The three binary segments
 * are concatenated and base64url-encoded (no padding) as one payload.
 *
 * Key discipline:
 * - `NDIGO_SECRET_KEY` is base64 or base64url of EXACTLY 32 bytes (AES-256);
 *   the decoder is Node's `base64url`, which also accepts the standard
 *   `+`/`/`/`=` alphabet and ignores padding. Malformed or wrong-length keys
 *   fail at construction (startup), never at first decrypt.
 * - Passphrases are rejected outright — no KDF footgun; a raw 256-bit key is
 *   the only accepted shape.
 * - Missing key: `fromEnvironment()` throws (fail-loud wiring at the call
 *   site) — treat an empty value as unset. With no decryptor wired, the
 *   resolver fails open: marker-shaped values bind as literal plaintext with
 *   a one-shot warning (SEC-10).
 *
 * Security properties:
 * - AEAD: GCM authenticates the ciphertext + AAD; tamper or wrong key →
 *   `IllegalStateError`, never plaintext.
 * - Key-path AAD binding: the resolver passes the property key (`db.password`)
 *   as additional authenticated data — ciphertext moved between key paths
 * fails auth at lookup.
 * - Fresh random 96-bit nonce per encryption; no nonce reuse in a key
 *   lifetime (random nonce collision bound p ≈ n²/2⁹⁷ — negligible at
 *   config-file scale, documented).
 *
 * The version segment (`v1`) is the rotation/migration seam: a v2 keystore,
 * a KMS envelope, or a JWE backend can coexist behind the same marker.
 *
 * Rotation procedure (single-key, all-or-nothing): rotating `NDIGO_SECRET_KEY`
 * invalidates every existing `{cipher:v1:...}` marker until they are
 * re-encrypted. Rotate by (1) re-encrypting all markers with the new key
 * (then deploy), or (2) deploying the new key and re-encrypting before the
 * old key is destroyed — there is no dual-key read path yet, so mid-rotation
 * config fails loud (safe) until markers are migrated.
 */
import { IllegalStateError } from '@ndigo/core';
import { createCipheriv, createDecipheriv, randomBytes, type CipherGCM, type DecipherGCM } from 'node:crypto';
import { parseSecretMarker, SecretCipher } from '@ndigo/context';

/**
 * The environment variable carrying the raw AES-256 key (base64 or base64url,
 * 32 bytes).
 */
export const NDIGO_SECRET_KEY = 'NDIGO_SECRET_KEY';

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const VERSION = 'v1';
const SCHEME = 'cipher';

const base64url = (bytes: Buffer): string => Buffer.from(bytes).toString('base64url');

/** The three binary slices decoded out of one base64url payload. */
interface DecodedPayload {
    iv: Buffer;
    tag: Buffer;
    ciphertext: Buffer;
}

/**
 * Decodes `<iv><tag><ciphertext>` from a single base64url payload.
 *
 * `Buffer.from(..., 'base64url')` accepts padding or no padding; the fixed
 * iv/tag byte prefixes are sliced off, remainder = ciphertext.
 */
const decodePayload = (payload: string): DecodedPayload => {
    const raw = Buffer.from(payload, 'base64url');
    if (raw.length < IV_BYTES + TAG_BYTES) {
        throw new IllegalStateError(`Secret payload too short (${raw.length} bytes); expected iv+tag+ciphertext`);
    }
    return {
        iv: raw.subarray(0, IV_BYTES),
        tag: raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES),
        ciphertext: raw.subarray(IV_BYTES + TAG_BYTES),
    };
};

/**
 * AES-256-GCM {@link SecretCipher} implementation ( rung 1).
 *
 * The reference backend for at-rest config secrets: zero dependencies
 * (platform-standard `node:crypto`), versioned marker, key-path AAD binding.
 *
 * @example
 * ```ts
 * import { AESGCMCipher } from '@ndigo/platform-node';
 *
 * const cipher = new AESGCMCipher(Buffer.alloc(32, 7));
 * const marker = cipher.encrypt('s3cret', 'db.password');
 *
 * console.log(marker.startsWith('{cipher:v1:')); // true
 * console.log(cipher.decrypt(marker, 'db.password')); // 's3cret'
 * ```
 */
export class AESGCMCipher implements SecretCipher {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "AESGCMCipher".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object AESGCMCipher]"
     */
    get [Symbol.toStringTag](): string {
        return 'AESGCMCipher';
    }

    /**
     * The scheme id dispatched on markers: `cipher`.
     */
    readonly scheme = SCHEME;

    /**
     * Capabilities: AAD-binding supported (required by the wiring gate).
     */
    readonly capabilities = Object.freeze({ aad: true });

    #key: Buffer;

    /**
     * Creates a cipher over the given raw key.
     *
     * @param key - Base64 or base64url encoding of exactly 32 bytes, or the
     * raw 32-byte buffer/array. Any other length or non-base64 input fails
     * loudly here.
     * @throws When the key is not exactly 32 bytes.
     */
    constructor(key: string | Buffer | Uint8Array) {
        const raw = typeof key === 'string' ? Buffer.from(key, 'base64url') : Buffer.from(key);
        if (raw.length !== KEY_BYTES) {
            throw new IllegalStateError(
                `${NDIGO_SECRET_KEY} must be base64 or base64url of exactly ${KEY_BYTES} bytes (AES-256); ` +
                    `got ${raw.length} bytes. Use a raw random key, never a passphrase.`
            );
        }
        this.#key = raw;
    }

    /**
     * Creates a cipher from `NDIGO_SECRET_KEY` in the environment.
     *
     * The key may be base64 or base64url. An unset or empty-string value is
     * reported as "not set"; a present but malformed value fails the 32-byte
     * length check in the constructor.
     *
     * @param environment - The environment to read the key from (defaults to
     * `process.env`).
     * @returns The configured cipher.
     * @throws When `NDIGO_SECRET_KEY` is missing or malformed.
     */
    static fromEnvironment(environment: Record<string, string | undefined> = process.env): AESGCMCipher {
        const encoded = environment?.[NDIGO_SECRET_KEY];
        if (!encoded) {
            throw new IllegalStateError(
                `${NDIGO_SECRET_KEY} is not set — encrypted config values cannot be decrypted. ` +
                    'Set it to base64 or base64url of exactly 32 bytes, or remove the {cipher:...} values.'
            );
        }
        return new AESGCMCipher(encoded);
    }

    /**
     * Encrypts a plaintext value into a `{cipher:v1:...}` marker.
     *
     * @param plain - The plaintext value.
     * @param aad - Additional authenticated data (the key path).
     * @returns The secret marker to store in configuration.
     */
    encrypt(plain: string, aad?: string): string {
        const iv = randomBytes(IV_BYTES);
        const cipher = this.#cipherFor(iv);
        if (aad) cipher.setAAD(Buffer.from(aad, 'utf8'));
        const ciphertext = Buffer.concat([cipher.update(Buffer.from(plain, 'utf8')), cipher.final()]);
        const tag = cipher.getAuthTag();
        return `{${SCHEME}:${VERSION}:${base64url(Buffer.concat([iv, tag, ciphertext]))}}`;
    }

    /**
     * Decrypts a `{cipher:v1:...}` marker back to plaintext.
     *
     * @param marker - The stored marker.
     * @param aad - The additional authenticated data the value was bound to
     * (the key path). A mismatch fails auth.
     * @returns The plaintext value.
     * @throws On tamper, wrong key, wrong AAD, or an
     * unsupported scheme/version.
     */
    decrypt(marker: string, aad?: string): string {
        const parsed = parseSecretMarker(marker);
        if (!parsed) {
            throw new IllegalStateError(`Malformed secret marker: expected {scheme[:version]:payload}`);
        }
        const { scheme, version, payload } = parsed;
        if (scheme !== SCHEME) {
            throw new IllegalStateError(`Not a ${SCHEME} marker (scheme "${scheme}")`);
        }
        if (version !== VERSION) {
            throw new IllegalStateError(
                `Unsupported ${SCHEME} marker version "${version ?? '(none)'}" — only ${VERSION} is supported. ` +
                    'The version prefix is the migration seam; unknown versions never fall back to plaintext.'
            );
        }
        const { iv, tag, ciphertext } = decodePayload(payload);
        const decipher: DecipherGCM = createDecipheriv('aes-256-gcm', this.#key, iv);
        if (aad) decipher.setAAD(Buffer.from(aad, 'utf8'));
        decipher.setAuthTag(tag);
        try {
            return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
        } catch {
            throw new IllegalStateError(
                'Secret decryption failed: authentication rejected (tampered value, wrong key, or wrong key path)'
            );
        }
    }

    #cipherFor(iv: Buffer): CipherGCM {
        return createCipheriv('aes-256-gcm', this.#key, iv);
    }
}
