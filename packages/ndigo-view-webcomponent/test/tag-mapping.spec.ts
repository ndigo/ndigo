/**
 */
import '@tsmetadata/polyfill';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tagMapping } from '../src/tag-mapping.js';

// Mock customElements API. jsdom installs `customElements` on `window` as a
// getter-only accessor, so it is replaced through Vitest's global stub rather
// than by assignment (which throws on the jsdom global in Vitest 5).
const mockDefine = vi.fn();
const mockGet = vi.fn();
vi.stubGlobal('customElements', { define: mockDefine, get: mockGet });

describe('@tagMapping decorator (TC39)', () => {
    beforeEach(() => {
        mockDefine.mockClear();
        mockGet.mockReset();
        mockGet.mockReturnValue(undefined);
    });

    describe('Basic functionality', () => {
        it('stores tag name on class', () => {
            @tagMapping('user-profile')
            class UserProfileElement extends HTMLElement {}

            expect(tagMapping.get(UserProfileElement)).toBe('user-profile');
        });

        it('calls customElements.define() with tag name and class', () => {
            @tagMapping('my-component')
            class MyComponent extends HTMLElement {}

            expect(mockDefine).toHaveBeenCalledWith('my-component', MyComponent);
            expect(mockDefine).toHaveBeenCalledTimes(1);
        });

        it('is a no-op when the same class already owns the tag', () => {
            const registry = new Map<string, CustomElementConstructor>();
            mockDefine.mockImplementation((name: string, ctor: CustomElementConstructor) => registry.set(name, ctor));
            mockGet.mockImplementation((name: string) => registry.get(name));

            // Stacked decorators: the inner one defines, the outer sees it registered.
            @tagMapping('reused-element')
            @tagMapping('reused-element')
            class ReusedElement extends HTMLElement {}

            expect(mockDefine).toHaveBeenCalledTimes(1);
            expect(tagMapping.get(ReusedElement)).toBe('reused-element');
        });

        it('throws a descriptive error when another class owns the tag', () => {
            class FirstElement extends HTMLElement {}
            mockGet.mockReturnValue(FirstElement);

            expect(() => {
                @tagMapping('shared-tag')
                class SecondElement extends HTMLElement {}
            }).toThrow(/already registered by FirstElement/u);
            expect(mockDefine).not.toHaveBeenCalled();
        });

        it('is a no-op when a same-named class owns the tag (module re-evaluation after vi.resetModules)', () => {
            class RelayAppList extends HTMLElement {}
            mockGet.mockReturnValue(RelayAppList);

            // A second evaluation of the same module produces a new constructor
            // with the same name; it must not throw, and must not re-define.
            const reEvaluated = class RelayAppList extends HTMLElement {};
            expect(() =>
                tagMapping('relay-app-list')(reEvaluated, {
                    kind: 'class',
                    metadata: {},
                } as unknown as ClassDecoratorContext)
            ).not.toThrow();
            expect(mockDefine).not.toHaveBeenCalled();
        });

        it('stores tag name accessible from instance', () => {
            @tagMapping('dashboard-widget')
            class DashboardWidget extends HTMLElement {}

            // Don't instantiate in jsdom - just verify the class has the metadata
            // and it would be accessible from an instance via constructor
            expect(tagMapping.get(DashboardWidget)).toBe('dashboard-widget');

            // Simulate instance access pattern (instance.constructor)
            const fakeInstance = Object.create(DashboardWidget.prototype);
            expect(tagMapping.get(fakeInstance)).toBe('dashboard-widget');
        });

        it('handles different tag names', () => {
            @tagMapping('login-form')
            class LoginForm extends HTMLElement {}

            @tagMapping('signup-form')
            class SignupForm extends HTMLElement {}

            expect(tagMapping.get(LoginForm)).toBe('login-form');
            expect(tagMapping.get(SignupForm)).toBe('signup-form');
        });
    });

    describe('Helper functions', () => {
        it('tagMapping.has() returns true when tag mapping exists', () => {
            @tagMapping('home-page')
            class HomePage extends HTMLElement {}

            expect(tagMapping.has(HomePage)).toBe(true);
        });

        it('tagMapping.has() returns false when tag mapping does not exist', () => {
            class PlainElement extends HTMLElement {}

            expect(tagMapping.has(PlainElement)).toBe(false);
        });

        it('tagMapping.define() manually sets tag name WITHOUT calling customElements.define()', () => {
            class ManualElement extends HTMLElement {}

            const callsBefore = mockDefine.mock.calls.length;

            tagMapping.define('manual-element', ManualElement);

            expect(tagMapping.get(ManualElement)).toBe('manual-element');
            expect(tagMapping.has(ManualElement)).toBe(true);
            // define() helper should NOT call customElements.define()
            expect(mockDefine.mock.calls.length).toBe(callsBefore);
        });

        it('tagMapping.delete() removes tag mapping', () => {
            @tagMapping('temp-element')
            class TempElement extends HTMLElement {}

            expect(tagMapping.has(TempElement)).toBe(true);

            tagMapping.delete(TempElement);

            expect(tagMapping.has(TempElement)).toBe(false);
            expect(tagMapping.get(TempElement)).toBeUndefined();
        });
    });

    describe('Edge cases', () => {
        it('handles empty string tag name', () => {
            @tagMapping('')
            class EmptyTag extends HTMLElement {}

            expect(tagMapping.get(EmptyTag)).toBe('');
            expect(mockDefine).toHaveBeenCalledWith('', EmptyTag);
        });

        it('preserves constructor and prototype', () => {
            @tagMapping('test-element')
            class TestElement extends HTMLElement {
                name = 'test';
                greet() {
                    return 'hello';
                }
            }

            // Verify metadata and structure without instantiation in jsdom
            expect(tagMapping.get(TestElement)).toBe('test-element');

            // Verify prototype chain is intact
            const fakeInstance = Object.create(TestElement.prototype);
            fakeInstance.name = 'test';
            expect(fakeInstance.name).toBe('test');
            expect(fakeInstance.greet()).toBe('hello');
            expect(fakeInstance.constructor).toBe(TestElement);
        });

        it('works with classes that extend other classes', () => {
            class BaseElement extends HTMLElement {
                baseMethod() {
                    return 'base';
                }
            }

            @tagMapping('extended-element')
            class ExtendedElement extends BaseElement {
                extendedMethod() {
                    return 'extended';
                }
            }

            // Verify metadata without instantiation in jsdom
            expect(tagMapping.get(ExtendedElement)).toBe('extended-element');

            // Verify prototype chain is intact
            const fakeInstance = Object.create(ExtendedElement.prototype);
            expect(fakeInstance.baseMethod()).toBe('base');
            expect(fakeInstance.extendedMethod()).toBe('extended');
        });

        it('last decorator wins when multiple applied (bottom-up execution)', () => {
            @tagMapping('second-element')
            @tagMapping('first-element')
            class MultiElement extends HTMLElement {}

            // TC39 decorators execute bottom-to-top, so 'first-element' is written first,
            // then 'second-element' overwrites it
            expect(tagMapping.get(MultiElement)).toBe('second-element');

            // customElements.define() should be called twice (once per decorator)
            expect(mockDefine).toHaveBeenCalledTimes(2);
            expect(mockDefine).toHaveBeenCalledWith('first-element', MultiElement);
            expect(mockDefine).toHaveBeenCalledWith('second-element', MultiElement);
        });
    });
});
