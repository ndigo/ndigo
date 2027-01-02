/**
 * Duplicate view-name diagnostics across resolvers: startup/inspect rejection,
 * runtime guard, and render-failure attribution.
 */
import { MetadataConfigApplicationContext } from '@ndigo/context';
import { PathRoute, type Route } from '@ndigo/router';
import {
    a2uiViewResolver,
    ContentNegotiationManager,
    ContentNegotiationViewResolver,
    type View,
    type ViewResolver,
} from '@ndigo/view';
import { describe, expect, test } from 'vitest';
import { AbstractDispatcher } from '../src/dispatcher';
import { DuplicateViewNameError, ViewRenderError } from '../src/error';
import { ModelAndView } from '../src/model-and-view';

class PathLikeResolver implements ViewResolver {
    readonly viewNames?: readonly (string | RegExp)[];
    readonly #view: View | null;

    get [Symbol.toStringTag](): string {
        return 'PathLikeResolver';
    }

    constructor(viewNames: readonly (string | RegExp)[] | undefined, view: View | null = null) {
        this.viewNames = viewNames;
        this.#view = view;
    }

    async resolveViewName(): Promise<View | null> {
        return this.#view;
    }
}

class NegotiatedConflictResolver extends ContentNegotiationViewResolver {
    constructor() {
        super({
            resolveMediaTypes: () => [],
        } as unknown as ContentNegotiationManager);
        this.viewResolvers = [a2uiViewResolver('incident-triage')];
    }
}

class CrashingViewResolver implements ViewResolver {
    get [Symbol.toStringTag](): string {
        return 'CrashingViewResolver';
    }

    async resolveViewName(name: string): Promise<View | null> {
        if (name !== 'incident-triage') return null;
        return {
            mediaType: null,
            render(): void {
                throw new ReferenceError('incident is not defined');
            },
        };
    }
}

const route = (): Route => new PathRoute('/incidents/1/triage');

function dispatcherWith(resolvers: ViewResolver[]): AbstractDispatcher {
    const dispatcher = new AbstractDispatcher();
    const context = new MetadataConfigApplicationContext('view-resolver-diagnostics');
    context.setValue('viewResolvers', resolvers);
    dispatcher.initStrategies(context);
    return dispatcher;
}

describe('duplicate view-name diagnostics', () => {
    test('rejects duplicate declared view names at startup, naming both resolvers', () => {
        const resolvers: ViewResolver[] = [
            new PathLikeResolver([/^incident-triage$/]),
            new NegotiatedConflictResolver(),
        ];

        expect(() => dispatcherWith(resolvers)).toThrow(DuplicateViewNameError);
        try {
            dispatcherWith(resolvers);
        } catch (error) {
            expect((error as Error).message).toContain('"incident-triage"');
            expect((error as Error).message).toContain('PathLikeResolver (resolver #1)');
            expect((error as Error).message).toContain('ContentNegotiationViewResolver (resolver #2)');
        }
    });

    test('allows distinct declared names and dynamic resolvers without static claims', () => {
        const resolvers: ViewResolver[] = [
            new PathLikeResolver(['home', /^report-/]),
            new PathLikeResolver(['board']),
            { resolveViewName: async () => null },
        ];

        expect(() => dispatcherWith(resolvers)).not.toThrow();
    });

    test('guards resolution when the chain is assigned without startup validation', async () => {
        const first = new PathLikeResolver(['incident-triage']);
        const second = new PathLikeResolver([/^incident-triage$/]);
        const dispatcher = new AbstractDispatcher();
        dispatcher.viewResolvers = [first, second];

        await expect(dispatcher.render(new ModelAndView('incident-triage'), route())).rejects.toThrow(
            DuplicateViewNameError
        );
        await expect(dispatcher.render(new ModelAndView('incident-triage'), route())).rejects.toThrow(
            /PathLikeResolver \(resolver #1\).*PathLikeResolver \(resolver #2\)/u
        );
    });

    test('names the claiming resolver when a view render fails through a multi-resolver chain', async () => {
        const dispatcher = new AbstractDispatcher();
        dispatcher.viewResolvers = [new CrashingViewResolver(), new PathLikeResolver(['other'])];

        let caught: unknown;
        try {
            await dispatcher.render(new ModelAndView('incident-triage'), route());
        } catch (error) {
            caught = error;
        }
        expect(caught).toBeInstanceOf(ViewRenderError);
        expect(caught).toMatchObject({
            viewName: 'incident-triage',
            resolverName: 'CrashingViewResolver (resolver #1)',
        });
        expect((caught as ViewRenderError).cause).toBeInstanceOf(ReferenceError);
        expect((caught as ViewRenderError).message).toContain('incident is not defined');
    });

    test('keeps the original error object for a single-resolver chain', async () => {
        const failure = new Error('single view failed');
        const dispatcher = new AbstractDispatcher();
        dispatcher.viewResolvers = [
            {
                resolveViewName: async () => ({
                    mediaType: null,
                    render(): void {
                        throw failure;
                    },
                }),
            },
        ];

        await expect(dispatcher.render(new ModelAndView('page'), route())).rejects.toBe(failure);
    });
});
