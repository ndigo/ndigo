/**
 * Tests for the unadvised-annotation diagnostic.
 *
 * The diagnostic must warn about annotations an advice rule was expected to
 * claim — and about nothing else: scanner, guard, and interceptor metadata
 * declares member-scoped keys that nothing advises by design.
 */
import '@tsmetadata/polyfill';
import { describe, test, expect } from 'vitest';
import { methodAnnotation } from '@ndigo/core';
import { annotatedMembers, unadvisedAnnotationWarning } from '../src/diagnostics';

describe('annotatedMembers', () => {
    const audited = methodAnnotation<{ action: string }>('diag-members:audited');

    test('lists member-scoped keys of the class and its ancestors', () => {
        class Base {
            @audited({ action: 'base' })
            base(): void {}
        }
        class Sub extends Base {
            @audited({ action: 'sub' })
            sub(): void {}
        }

        expect(annotatedMembers(Sub)).toContain('diag-members:audited:sub');
        // The inherited declaration is the same key on the base record.
        expect(annotatedMembers(Sub)).toContain('diag-members:audited:base');
        expect(annotatedMembers(new Sub())).toContain('diag-members:audited:base');
    });

    test('ignores class-level (two-segment) keys', () => {
        const flagged = methodAnnotation<true>('diag-members:flagged');
        class Marked {
            @flagged(true)
            run(): void {}
        }

        expect(annotatedMembers(Marked)).toEqual(['diag-members:flagged:run']);
    });
});

describe('unadvisedAnnotationWarning', () => {
    // Fresh keys per test: the diagnostic reports each class once, and the
    // advised marker is global per key.
    const freshKey = (suffix: string): string => `diag-warn:${suffix}-${Math.random().toString(36).slice(2, 8)}`;

    test('warns when an advice-claiming annotation is unclaimed', () => {
        const audited = methodAnnotation<{ action: string }>(freshKey('audited'));
        class Orphan {
            @audited({ action: 'orphan' })
            run(): string {
                return 'ok';
            }
        }

        expect(unadvisedAnnotationWarning(Orphan, 'orders')).toContain("declares annotations on 'run'");
    });

    test('stays silent when the only annotations are not advice-claiming', () => {
        const routed = methodAnnotation<true>(freshKey('routed'), { advised: false });
        class Controller {
            @routed(true)
            get(): string {
                return 'ok';
            }
        }

        expect(unadvisedAnnotationWarning(Controller, 'orders')).toBeUndefined();
    });

    test('names only the advice-claiming members in a mixed class', () => {
        const routed = methodAnnotation<true>(freshKey('routed'), { advised: false });
        const audited = methodAnnotation<{ action: string }>(freshKey('audited'));
        class Mixed {
            @routed(true)
            get(): string {
                return 'ok';
            }

            @audited({ action: 'mixed' })
            submit(): string {
                return 'ok';
            }
        }

        const warning = unadvisedAnnotationWarning(Mixed, 'orders');
        expect(warning).toContain("'submit'");
        expect(warning).not.toContain("'get'");
    });

    test('warns for an inherited advice-claiming annotation', () => {
        const audited = methodAnnotation<{ action: string }>(freshKey('audited'));
        class Base {
            @audited({ action: 'inherited' })
            run(): string {
                return 'ok';
            }
        }
        class Sub extends Base {}

        expect(unadvisedAnnotationWarning(Sub, 'orders')).toContain("'run'");
    });
});
