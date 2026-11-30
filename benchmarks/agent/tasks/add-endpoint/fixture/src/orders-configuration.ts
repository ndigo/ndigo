/**
 */
import '@tsmetadata/polyfill';
import { configuration, entry } from '@ndigo/context';
import { OrdersController } from './orders-controller';

/**
 * Wires the orders app.
 */
@configuration
export class OrdersConfiguration {
    /**
     * The orders controller entry.
     *
     * @returns The controller instance.
     */
    @entry()
    ordersController(): OrdersController {
        return new OrdersController();
    }
}
