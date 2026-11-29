/**
 * Browser-flavored dispatcher.
 */
import { AbstractDispatcher } from '@ndigo/dispatcher';

/**
 * Browser application dispatcher.
 *
 * @example
 * ```ts
 * import { BrowserDispatcher } from '@ndigo/platform-web';
 * import { GenericApplicationContext } from '@ndigo/context';
 *
 * const context = new GenericApplicationContext('app');
 * context.refresh();
 *
 * const dispatcher = new BrowserDispatcher();
 * dispatcher.setApplicationContext(context);
 * dispatcher.start();
 *
 * console.log(dispatcher.isRunning); // true
 * ```
 */
export class BrowserDispatcher extends AbstractDispatcher {
    /** {@inheritDoc} */
    get [Symbol.toStringTag](): string {
        return 'BrowserDispatcher';
    }
}
