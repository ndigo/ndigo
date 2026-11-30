// @vitest-environment node
/**
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { bootNodeApp, MockHTTP } from '@ndigo/test';
import type { NdigoTestApp } from '@ndigo/test';
import { OrdersConfiguration } from '../src/orders-configuration';

describe('orders api', () => {
    let app: NdigoTestApp;
    let mockHTTP: MockHTTP;

    beforeAll(() => {
        app = bootNodeApp([OrdersConfiguration]);
        mockHTTP = new MockHTTP(app);
    });

    afterAll(() => {
        app.close();
    });

    test('GET /orders lists every order', async () => {
        const res = await mockHTTP.get('/orders').exec();

        expect(res.response.status).toBe(200);
        expect(res.json()).toEqual([
            { id: 'o-1', total: 4200 },
            { id: 'o-2', total: 1999 },
            { id: 'o-3', total: 12500 },
        ]);
    });
});
