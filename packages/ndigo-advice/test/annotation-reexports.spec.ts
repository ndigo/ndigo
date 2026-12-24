/**
 * The declaration factories re-exported by `@ndigo/advice`: a rule author
 * declares and matches from one import site. The storage primitives stay in
 * `@ndigo/core` — these are the same functions.
 */
import '@tsmetadata/polyfill';
import { describe, expect, test } from 'vitest';
import { methodAnnotation as coreMethodAnnotation } from '@ndigo/core';

import {
    annotationOf,
    classAnnotation,
    dualAnnotation,
    fieldAnnotation,
    hasAnnotation,
    methodAnnotation,
} from '../src/index';
import { interceptMethods } from '../src/weave';
import type { MethodInterceptor, MethodInvocation } from '../src/interceptor';

describe('annotation factory re-exports', () => {
    test('are the core implementations, re-exported', () => {
        expect(methodAnnotation).toBe(coreMethodAnnotation);
    });

    test('a custom annotation declares, matches, and advises from one import site', () => {
        const audited = methodAnnotation<{ action: string }>('docs:audited');

        class OrderService {
            @audited({ action: 'order.place' })
            place(order: string): string {
                return `ok:${order}`;
            }
        }

        const actions: string[] = [];
        const auditor: MethodInterceptor = {
            invoke(invocation: MethodInvocation, next: () => unknown) {
                actions.push(invocation.annotation(audited)?.action ?? 'unknown');
                return next();
            },
        };

        const service = interceptMethods(new OrderService(), [{ when: hasAnnotation(audited), use: auditor }]);
        expect(service.place('widget')).toBe('ok:widget');
        expect(actions).toEqual(['order.place']);
    });

    test('the reader resolves through the re-exported annotationOf', () => {
        const scheduled = classAnnotation<{ cron: string }>('docs:scheduled');
        @scheduled({ cron: '0 * * * *' })
        class Jobs {
            run(): void {}
        }
        expect(annotationOf(Jobs, scheduled)?.cron).toBe('0 * * * *');
    });

    test('field and dual factories are exported too', () => {
        expect(typeof fieldAnnotation).toBe('function');
        expect(typeof dualAnnotation).toBe('function');
    });
});
