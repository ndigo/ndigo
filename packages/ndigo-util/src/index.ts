/**
 * Common utilities: environment, errors, timing, crypto, and type guards.
 *
 * @example
 * ```ts
 * import { getEnv, is, toError } from '@ndigo/util';
 *
 * const port = getEnv('PORT', '8080');
 *
 * console.log(Number(port));     // 8080
 * console.log(is(String, port)); // true
 * console.log(toError('boom').message); // 'boom'
 * ```
 */
export { getEnv, isDevMode } from './env.js';
export { getErrorChain, getErrorMessage, isError, toError } from './error.js';
export { delay } from './timing.js';
export { randomHex, randomToken } from './crypto/index.js';
export { is, like } from './type/index.js';
