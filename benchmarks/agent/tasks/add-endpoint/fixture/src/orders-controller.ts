/**
 */
import '@tsmetadata/polyfill';
import { getMapping, requestMapping } from '@ndigo/dispatcher';

/**
 * One order in the demo store.
 */
export interface Order {
    /** The order id. */
    readonly id: string;
    /** The order total in cents. */
    readonly total: number;
}

/** The demo store: small, immutable, in memory. */
export const ORDERS: readonly Order[] = [
    { id: 'o-1', total: 4200 },
    { id: 'o-2', total: 1999 },
    { id: 'o-3', total: 12500 },
];

/**
 * Serves the demo order store.
 */
@requestMapping('/')
export class OrdersController {
    /**
     * Lists every order in the store.
     *
     * @returns All orders.
     */
    @getMapping('/orders')
    list(): readonly Order[] {
        return ORDERS;
    }
}
