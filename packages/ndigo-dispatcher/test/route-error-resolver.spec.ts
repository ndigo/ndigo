import { describe, test, beforeEach, afterEach, expect } from 'vitest';
import { AbstractDispatcher } from '../src/dispatcher';
import routeErrorResolverContext from './assets/route-error-resolver-context';
import { handleRouteSpy, renderSpy } from './test-strategies';
import {
    DefaultRouteErrorResolver,
    MetadataErrorResolver,
    SimpleMappingErrorResolver,
} from '../src/route-error-resolver';
import { FrameworkError } from '@ndigo/core';
import { RouteHandlerMethod } from '../src/route-handler-method';
import { errorMapping } from '../src/error-mapping';
import { ModelAndView } from '../src/model-and-view';
import { Route } from '@ndigo/router';

describe('MetadataErrorResolver', () => {
    // Tests need only the path; the rest of Route is filled by the router.
    const toRoute = (path: string): Route => ({ path }) as unknown as Route,
        badRoute = toRoute('/bad/bad'),
        badRangeRoute = toRoute('/bad/range'),
        badReferenceRoute = toRoute('/bad/reference'),
        badSyntaxRoute = toRoute('/bad/syntax');

    describe('instance', () => {
        let dispatcher: AbstractDispatcher;

        beforeEach(() => {
            dispatcher = new AbstractDispatcher();
            dispatcher.initStrategies(routeErrorResolverContext);
        });

        afterEach(() => {
            dispatcher = undefined as unknown as AbstractDispatcher;
        });

        test('it should resolve errors', async () => {
            await Promise.all([
                dispatcher.dispatch(badRoute),
                dispatcher.dispatch(badRangeRoute),
                dispatcher.dispatch(badReferenceRoute),
                dispatcher.dispatch(badSyntaxRoute),
            ]);

            expect(renderSpy).toHaveBeenCalledWith(undefined, badRoute, undefined);
            expect(renderSpy).toHaveBeenCalledWith(undefined, badRangeRoute, undefined);
            expect(renderSpy).toHaveBeenCalledWith(undefined, badReferenceRoute, undefined);
            expect(renderSpy).toHaveBeenCalledWith(undefined, badSyntaxRoute, undefined);
        });
    });

    describe('inherited mappings', () => {
        class CustomError extends Error {}

        class BaseErrorHandler {
            @errorMapping(CustomError)
            handleCustomError() {
                return new ModelAndView('error');
            }
        }

        class SubErrorHandler extends BaseErrorHandler {}

        test('it should resolve a base-declared error mapping on a bare subclass handler', async () => {
            const errorResolver = new MetadataErrorResolver();

            const mav = await errorResolver.resolveError(
                { path: '/bad/custom' } as unknown as Route,
                new RouteHandlerMethod(new SubErrorHandler(), 'handleRequest'),
                new CustomError('custom')
            );

            expect(mav).not.toBeNull();
            expect(mav?.viewName).toBe('error');
        });
    });

    describe('mapped handler contract', () => {
        class DomainError extends Error {}

        const route = { path: '/orders/7' } as unknown as Route;

        test('the mapped method receives the (route, error, handlerMethod) triple', async () => {
            const seen: unknown[] = [];
            class Handlers {
                @errorMapping(DomainError)
                handleDomainError(currentRoute: Route, error: Error, failing: RouteHandlerMethod): ModelAndView {
                    seen.push(currentRoute, error, failing);
                    return new ModelAndView('error/domain');
                }
            }
            const error = new DomainError('boom'),
                failing = new RouteHandlerMethod(new Handlers(), 'place'),
                resolver = new MetadataErrorResolver();

            const mav = await resolver.resolveError(route, failing, error);

            expect(mav?.viewName).toBe('error/domain');
            expect(seen[0]).toBe(route);
            expect(seen[1]).toBe(error);
            expect(seen[2]).toBe(failing);
        });

        test('an async mapped handler is awaited', async () => {
            class Handlers {
                @errorMapping(DomainError)
                async handleDomainError(): Promise<ModelAndView> {
                    await Promise.resolve();
                    return new ModelAndView('error/async');
                }
            }
            const failing = new RouteHandlerMethod(new Handlers(), 'place');

            const mav = await new MetadataErrorResolver().resolveError(route, failing, new DomainError('boom'));

            // The resolution is the real ModelAndView — never a thenable the
            // dispatcher would misread as a view-less result.
            expect(mav?.viewName).toBe('error/async');
        });

        test('a throwing mapped handler resolves null so the chain continues', async () => {
            class Handlers {
                @errorMapping(DomainError)
                handleDomainError(): ModelAndView {
                    throw new Error('sink failed');
                }
            }
            const failing = new RouteHandlerMethod(new Handlers(), 'place');

            const mav = await new MetadataErrorResolver().resolveError(route, failing, new DomainError('boom'));

            expect(mav).toBeNull();
        });

        test('matching survives a duplicate copy of the error package', async () => {
            // Same class name, different constructor: what a second copy of
            // the error's package produces.
            const DoppelDomainError = class DomainError extends Error {};
            class Handlers {
                @errorMapping(DomainError)
                handleDomainError(): ModelAndView {
                    return new ModelAndView('error/domain');
                }
            }
            const failing = new RouteHandlerMethod(new Handlers(), 'place');

            const mav = await new MetadataErrorResolver().resolveError(route, failing, new DoppelDomainError('boom'));

            expect(mav?.viewName).toBe('error/domain');
        });
    });
});

describe('SimpleMappingErrorResolver', () => {
    class TestHandler {
        handleRoute = handleRouteSpy;
    }

    describe('instance', () => {
        let errorResolver: SimpleMappingErrorResolver;

        beforeEach(() => {
            errorResolver = new SimpleMappingErrorResolver('defaultError');
        });

        afterEach(() => {
            errorResolver = undefined as unknown as SimpleMappingErrorResolver;
        });

        test('it should resolve errors', async () => {
            let mav: ModelAndView | null;

            expect(errorResolver).toHaveProperty('defaultErrorView');
            expect(errorResolver.defaultErrorView).toBe('defaultError');

            errorResolver.mappedHandlerClasses = [TestHandler];
            const { errorMappings } = errorResolver;
            // The constructor always installs the map; guard for the null-typed field contract.
            if (errorMappings) {
                errorMappings.set('SyntaxError', 'syntaxError');
                errorMappings.set('ReferenceError', 'referenceError');
            }

            mav = await errorResolver.resolveError(
                { path: '/bad/syntax' } as unknown as Route,
                new TestHandler(),
                new SyntaxError()
            );
            expect(mav).toHaveProperty('viewName');
            expect(mav?.viewName).toBe('syntaxError');

            mav = await errorResolver.resolveError(
                { path: '/bad/syntax' } as unknown as Route,
                new TestHandler(),
                new ReferenceError()
            );
            expect(mav).toHaveProperty('viewName');
            expect(mav?.viewName).toBe('referenceError');

            mav = await errorResolver.resolveError(
                { path: '/foo' } as unknown as Route,
                new TestHandler(),
                new Error()
            );
            expect(mav).toHaveProperty('viewName');
            expect(mav?.viewName).toBe('defaultError');
        });
    });
});

describe('DefaultRouteErrorResolver (DSV-DISP-4)', () => {
    class WidgetNotFoundError extends FrameworkError {}

    test('maps a subclass through its preconfigured base-class mapping', async () => {
        const resolver = new DefaultRouteErrorResolver();

        // Pre-fix only the exact constructor name was looked up, so the
        // preconfigured `FrameworkError` mapping was dead for every subclass.
        const mav = await resolver.resolveError({} as Route, null, new WidgetNotFoundError('gone'));

        expect(mav?.viewName).toBe('error/framework');
    });

    test('a subclass-specific mapping wins over the base mapping', async () => {
        const resolver = new DefaultRouteErrorResolver();
        resolver.setErrorMapping('WidgetNotFoundError', 'widget/not-found');

        const mav = await resolver.resolveError({} as Route, null, new WidgetNotFoundError('gone'));

        expect(mav?.viewName).toBe('widget/not-found');
    });

    test('an unmapped error falls back to the default view', async () => {
        const resolver = new DefaultRouteErrorResolver();

        const mav = await resolver.resolveError({} as Route, null, new TypeError('boom'));

        expect(mav?.viewName).toBe('error/default');
    });
});

describe('SimpleMappingErrorResolver substring hierarchy (DSV-DISP-4)', () => {
    class TestHandler {
        handleRoute = handleRouteSpy;
    }

    test('matches a base-class substring, preferring the deepest match', async () => {
        const resolver = new SimpleMappingErrorResolver();
        resolver.mappedHandlerClasses = [TestHandler];
        resolver.errorMappings?.set('SyntaxError', 'syntax');
        resolver.errorMappings?.set('Error', 'any-error');

        // Deepest match (the error's own class) beats the broad `Error` key.
        expect((await resolver.resolveError({} as Route, new TestHandler(), new SyntaxError()))?.viewName).toBe(
            'syntax'
        );
        // Pre-fix exact-name lookup ignored the `Error` substring entirely and
        // fell through to the default (null here, as no default was set).
        expect((await resolver.resolveError({} as Route, new TestHandler(), new TypeError()))?.viewName).toBe(
            'any-error'
        );
    });
});
