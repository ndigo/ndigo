/**
 * OpenTelemetry instrumentation for `@ndigo/socket` STOMP surfaces.
 */
import { SpanKind } from '@opentelemetry/api';
import { STOMPBroker, STOMPClient } from '@ndigo/socket';
import { AbstractBaseInstrumentation } from '../base';

/**
 * OpenTelemetry instrumentation for `STOMPInstrumentation`.
 *
 * @example
 * ```ts
 * import { STOMPInstrumentation } from '@ndigo/telemetry';
 *
 * const instrumentation = new STOMPInstrumentation();
 * instrumentation.enable();
 *
 * console.log(instrumentation.instrumentationName); // '@ndigo/instrumentation-stomp'
 * console.log(Object.prototype.toString.call(instrumentation)); // '[object STOMPInstrumentation]'
 *
 * instrumentation.disable();
 * ```
 */
export class STOMPInstrumentation extends AbstractBaseInstrumentation {
    /**
     * The `Symbol.toStringTag` value for this instance.
     *
     * `Object.prototype.toString()` reads this symbol to render the
     * instance as `"[object <tag>]" ` (see MDN: Symbol.toStringTag).
     *
     * @returns The string "STOMPInstrumentation".
     *
     * @example
     * console.log(Object.prototype.toString.call(instance)); // "[object STOMPInstrumentation]"
     */
    get [Symbol.toStringTag](): string {
        return 'STOMPInstrumentation';
    }

    constructor() {
        super('stomp');
    }

    /**
     * Wraps the instrumented methods.
     */
    enable(): void {
        this._wrap(
            STOMPBroker.prototype,
            'handleSocket',
            this._patch({ name: 'STOMPBroker.handleSocket', kind: SpanKind.INTERNAL })
        );
        this._wrap(
            STOMPBroker.prototype,
            'publish',
            this._patch({ name: 'STOMPBroker.publish', kind: SpanKind.INTERNAL })
        );
        this._wrap(
            STOMPBroker.prototype,
            'history',
            this._patch({ name: 'STOMPBroker.history', kind: SpanKind.INTERNAL })
        );

        // `subscribe<T>` is generic; `_patchSync` types its wrapper against a
        // concrete return, so the wrapped slot is asserted to the method's own
        // generic signature — the runtime wrapper is a transparent passthrough.
        const subscribePatch = this._patchSync({
            name: 'STOMPClient.subscribe',
            kind: SpanKind.INTERNAL,
        }) as unknown as (original: STOMPClient['subscribe']) => STOMPClient['subscribe'];
        this._wrap(STOMPClient.prototype, 'subscribe', subscribePatch);
        this._wrap(STOMPClient.prototype, 'send', this._patch({ name: 'STOMPClient.send', kind: SpanKind.CLIENT }));
        this._wrap(
            STOMPClient.prototype,
            'disconnect',
            this._patchSync({ name: 'STOMPClient.disconnect', kind: SpanKind.INTERNAL })
        );
    }

    /**
     * Restores the original methods.
     */
    disable(): void {
        this._unwrap(STOMPBroker.prototype, 'handleSocket');
        this._unwrap(STOMPBroker.prototype, 'publish');
        this._unwrap(STOMPBroker.prototype, 'history');

        this._unwrap(STOMPClient.prototype, 'subscribe');
        this._unwrap(STOMPClient.prototype, 'send');
        this._unwrap(STOMPClient.prototype, 'disconnect');
    }
}
