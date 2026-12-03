/**
 */
import '@tsmetadata/polyfill';
import { describe, expect, it } from 'vitest';
import { viewMapping } from '../src/view-mapping.js';

describe('@viewMapping decorator (TC39)', () => {
    describe('Basic functionality', () => {
        it('stores view name on class', () => {
            @viewMapping('user-profile')
            class UserProfileView {}

            expect(viewMapping.get(UserProfileView)).toBe('user-profile');
        });

        it('stores view name on instance', () => {
            @viewMapping('dashboard')
            class DashboardView {}

            const instance = new DashboardView();
            expect(viewMapping.get(instance)).toBe('dashboard');
        });

        it('handles different view names', () => {
            @viewMapping('login-form')
            class LoginView {}

            @viewMapping('signup-form')
            class SignupView {}

            expect(viewMapping.get(LoginView)).toBe('login-form');
            expect(viewMapping.get(SignupView)).toBe('signup-form');
        });
    });

    describe('Helper functions', () => {
        it('viewMapping.has() returns true when view mapping exists', () => {
            @viewMapping('home')
            class HomeView {}

            expect(viewMapping.has(HomeView)).toBe(true);
        });

        it('viewMapping.has() returns false when view mapping does not exist', () => {
            class PlainView {}

            expect(viewMapping.has(PlainView)).toBe(false);
        });

        it('viewMapping.define() manually sets view name', () => {
            class ManualView {}

            viewMapping.define('manual-view', ManualView);

            expect(viewMapping.get(ManualView)).toBe('manual-view');
            expect(viewMapping.has(ManualView)).toBe(true);
        });

        it('viewMapping.delete() removes view mapping', () => {
            @viewMapping('temp-view')
            class TempView {}

            expect(viewMapping.has(TempView)).toBe(true);

            viewMapping.delete(TempView);

            expect(viewMapping.has(TempView)).toBe(false);
            expect(viewMapping.get(TempView)).toBeUndefined();
        });
    });

    describe('Edge cases', () => {
        it('handles empty string view name', () => {
            @viewMapping('')
            class EmptyView {}

            expect(viewMapping.get(EmptyView)).toBe('');
        });

        it('preserves constructor and prototype', () => {
            @viewMapping('test-view')
            class TestView {
                name = 'test';
                greet() {
                    return 'hello';
                }
            }

            const instance = new TestView();
            expect(instance.name).toBe('test');
            expect(instance.greet()).toBe('hello');
            expect(instance.constructor).toBe(TestView);
        });

        it('works with classes that extend other classes', () => {
            class BaseView {
                baseMethod() {
                    return 'base';
                }
            }

            @viewMapping('extended-view')
            class ExtendedView extends BaseView {
                extendedMethod() {
                    return 'extended';
                }
            }

            const instance = new ExtendedView();
            expect(viewMapping.get(ExtendedView)).toBe('extended-view');
            expect(instance.baseMethod()).toBe('base');
            expect(instance.extendedMethod()).toBe('extended');
        });

        it('last decorator wins when multiple applied (bottom-up execution)', () => {
            @viewMapping('second')
            @viewMapping('first')
            class MultiView {}

            // TC39 decorators execute bottom-to-top, so 'first' is written first,
            // then 'second' overwrites it
            expect(viewMapping.get(MultiView)).toBe('second');
        });
    });
});
