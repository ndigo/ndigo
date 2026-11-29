/**
 * The dispatcher contract and implementation.
 *
 * The dispatcher routes an incoming request to a handler and drives the
 * interceptor chain. `AbstractDispatcher` is the base; concrete platforms
 * (Node, web) provide transport-specific implementations.
 *
 * @example
 * ```ts
 * const dispatcher = new AbstractDispatcher();
 * await dispatcher.dispatch(request, response);
 * ```
 */

import { Null } from '@ndigo/core';
import { View, ViewTarget, ViewTargetingContext, likeProducerView, likeView, likeViewTarget } from '@ndigo/view';
import type { ProducerView } from '@ndigo/view';
import { Route, applyNegotiatedLanguage, applyNegotiatedTheme } from '@ndigo/router';
import { $aware } from '@ndigo/factory';
import { like } from '@ndigo/util/types';
import { ApplicationContext, likeApplicationContextAware } from '@ndigo/context';
import { getLogger } from '@ndigo/log';
import { VIEW_TARGET, VIEW_TARGET_ATTRIBUTE } from './context-tokens';

import { NoHandlerFoundError, NoViewFoundError } from './error';
import { RouteHandlerAdapter } from './route-handler-adapter';
import RouteHandlerExecutionChain from './route-handler-execution-chain';
import { ModelAndView } from './model-and-view';
import { AsRouteHandlerAdapterStrategy } from './strategies/route-handler-adapter-strategy';
import { AsRouteHandlerMappingStrategy } from './strategies/route-handler-mapping-strategy';
import { AsLanguageResolverStrategy } from './strategies/language-resolver-strategy';
import { AsRouteToViewNameTranslatorStrategy } from './strategies/route-to-view-name-translator-strategy';
import { AsThemeResolverStrategy } from './strategies/theme-resolver-strategy';
import { AsRouteErrorResolverStrategy } from './strategies/route-error-resolver-strategy';
import { AsViewResolverStrategy } from './strategies/view-resolver-strategy';
import { AsViewTargeterStrategy } from './strategies/view-targeter-strategy';
import { AsStrategyInitializer } from './strategies/strategy-initializer';

const logger = getLogger('ndigo-dispatcher:dispatcher');

/**
 * Interface for dispatching routes.
 *
 * @example
 * ```ts
 * const dispatcher: RouteDispatcher = new NodeDispatcher();
 * await dispatcher.dispatch(route);
 * ```
 */
export interface RouteDispatcher {
    /**
     * Dispatches the given route for processing.
     * @param route - The route to dispatch.
     */
    dispatch(route: Route): Promise<void>;
}

/**
 * Interface for rendering a {@link ModelAndView}.
 *
 * @example
 * ```ts
 * const renderer: RouteRenderer = dispatcher;
 * await renderer.render(mv, route);
 * ```
 */
export interface RouteRenderer {
    /**
     * Renders the given {@link ModelAndView} for the specified route.
     * @param mv - The {@link ModelAndView} to render.
     * @param route - The route associated with the {@link ModelAndView}.
     */
    render(mv: ModelAndView, route: Route): Promise<void>;
}

/**
 * Route attribute key under which the dispatcher records a dispatch/render
 * failure that it swallowed (DSV-B1).
 *
 * The dispatcher must not reject `dispatch()` — browser callers invoke
 * `void dispatcher.dispatch(route)` — so a handler-adapter, view-resolution,
 * or render failure that remains after `completeHandle` interceptors have run
 * is written to `route.attributes[DISPATCH_ERROR_ATTRIBUTE]` instead. A
 * platform adapter that owns an HTTP response reads it back with
 * {@link getDispatchError} to finalize a deterministic error response rather
 * than leaving the request open. The value is the `Error` that remained
 * unhandled; the attribute is absent when dispatch completed cleanly (or when
 * a resolved error view / streaming view already produced a response).
 */
export const DISPATCH_ERROR_ATTRIBUTE = '__dispatch:error';

/**
 * Records a swallowed dispatch failure on the route (DSV-B1).
 *
 * @param route - The route the dispatch was processing.
 * @param error - The error that remained unhandled after `completeHandle`.
 *
 * @example
 * ```ts
 * setDispatchError(route, error);
 * const recorded = getDispatchError(route);
 * ```
 */
export function setDispatchError(route: Route, error: Error): void {
    if (route.attributes) {
        route.attributes[DISPATCH_ERROR_ATTRIBUTE] = error;
    }
}

/**
 * Reads the swallowed dispatch failure recorded on the route, if any.
 *
 * @param route - The route the dispatch was processing.
 * @returns The recorded error, or `null` when dispatch completed
 *   without an unhandled failure.
 *
 * @example
 * ```ts
 * const error = getDispatchError(route);
 * ```
 */
export function getDispatchError(route: Route): Error | null {
    return (route.attributes?.[DISPATCH_ERROR_ATTRIBUTE] as Error | undefined) ?? null;
}

/**
 * An abstract, platform-independent application dispatcher.
 *
 * Dispatches routes to registered handlers, providing mapping, interceptors,
 * error handling, and view rendering. It is DOM-free: the view target is
 * resolved from the application context, so browser and Node specializations
 * extend this base (e.g. `@ndigo/platform-web`'s `BrowserDispatcher` and
 * `@ndigo/platform-node`'s `NodeDispatcher`).
 *
 * It can be used with just about any workflow, with the installation of the appropriate strategies and adapter classes.
 *
 * @example
 * ```ts
 * import { AbstractDispatcher } from '@ndigo/dispatcher';
 *
 * const dispatcher = new AbstractDispatcher();
 * dispatcher.start();
 *
 * console.log(dispatcher.isRunning); // true
 * dispatcher.stop();
 * console.log(dispatcher.isRunning); // false
 * ```
 */
export class AbstractDispatcher
    extends AsViewTargeterStrategy(
        AsViewResolverStrategy(
            AsRouteErrorResolverStrategy(
                AsThemeResolverStrategy(
                    AsRouteToViewNameTranslatorStrategy(
                        AsLanguageResolverStrategy(
                            AsRouteHandlerMappingStrategy(AsRouteHandlerAdapterStrategy(AsStrategyInitializer(Null)))
                        )
                    )
                )
            )
        )
    )
    implements RouteDispatcher, RouteRenderer
{
    /**
     * The application context.
     */
    applicationContext!: ApplicationContext;
    /**
     * The default view name to use if none is specified.
     */
    defaultViewName: string = 'index';
    #activeView: View | null = null;

    /**
     * Marks the value as `Aware` for the factory's aware injection, so the
     * application context is injected when the dispatcher is registered as an
     * entry.
     */
    get [$aware](): boolean {
        return true;
    }

    /**
     * Injects the owning application context, used by {@link start} to
     * initialize strategies.
     *
     * @param context - The application context that owns this dispatcher.
     */
    setApplicationContext(context: ApplicationContext): void {
        this.applicationContext = context;
    }

    #lifecycleStarted: boolean = false;

    /** `ManagedLifecycle` — whether the lifecycle has driven strategy init. */
    get isRunning(): boolean {
        return this.#lifecycleStarted;
    }

    /** `ManagedLifecycle` — initialize after the handler mapping, before the server. */
    readonly phase = -90;

    /** `ManagedLifecycle` — dispatchers must initialize once the context refreshes. */
    readonly isAutoStartup = true;

    /**
     * `ManagedLifecycle` — initialize strategies from the application context.
     * Runs on refresh, after every configuration has registered.
     */
    start(): void {
        this.#lifecycleStarted = true;
        if (this.applicationContext) {
            this.initStrategies(this.applicationContext);
        }
    }

    /**
     * `ManagedLifecycle` — strategies are immutable once initialized; nothing to
     * release. Present so this type is a well-behaved lifecycle entry.
     */
    stop(): void {
        this.#lifecycleStarted = false;
    }
    /**
     * Views obtained through the resolver chain. Resolvers cache their
     * instances (singletons owned by the cache), so the dispatcher must not
     * destroy them — only handler-created (ephemeral) views are destroyed
     * when replaced.
     */
    readonly #resolvedViews = new WeakSet<View>();

    /**
     * Returns the string tag for this dispatcher.
     */
    get [Symbol.toStringTag](): string {
        return 'AbstractDispatcher';
    }

    #isDestroyableView(view: View): view is View & { destroy(): void | Promise<void> } {
        // Not likeDestroyable(): views are not lifecycle entries — they carry no
        // `destroyed` flag, so the destroy-callable shape alone is the contract.
        return like({ destroy: Function })(view);
    }

    /**
     * Dispatches the given route for processing.
     *
     * @param route - The route to dispatch.
     * @returns A promise that resolves once the route is fully processed.
     */
    async dispatch(route: Route): Promise<void> {
        let dispatchError: Error | null = null,
            mappedHandler: RouteHandlerExecutionChain | null = null,
            mv: ModelAndView | null = null;
        try {
            mappedHandler = this.getHandler(route);
            if (!mappedHandler) {
                throw new NoHandlerFoundError(route);
            }

            // Interceptors run BEFORE handler-adapter resolution (standard MVC
            // ordering): a denial (auth, CSRF, CORS preflight short-circuit)
            // must be able to finalize a response even when no adapter
            // supports the handler — e.g. an unmatched-route preflight.
            if ((await mappedHandler.applyPreHandle(route)) === false) {
                await this._processDispatchResult(route, mappedHandler, null, null);
                return;
            }

            const handlerAdapter: RouteHandlerAdapter = this.getHandlerAdapter(mappedHandler.handler);

            mv = await handlerAdapter.handle(route, mappedHandler.handler);
            this.#applyDefaultViewName(route, mv);
            await mappedHandler.applyPostHandle(route, mv);
        } catch (error) {
            dispatchError = error as Error;
        }

        await this._processDispatchResult(route, mappedHandler ?? null, mv, dispatchError);
    }

    /**
     * Render the given `ModelAndView`. This is the last stage of handling a route.
     *
     * The shared pipeline: normalize the result, resolve a view (unless the
     * result already carries one), give document-producing platforms a chance
     * to write the whole document, otherwise resolve a target and render into
     * it.
     *
     * @param mv - The {@link ModelAndView} to render.
     * @param route - The route associated with the {@link ModelAndView}.
     * @returns A promise that resolves once the view has rendered.
     */
    async render(mv: ModelAndView, route: Route): Promise<void> {
        // A handler may return a bare view. Wrapping happens here rather than
        // in `dispatch()` so `postHandle` interceptors still observe the raw
        // handler result; platform document results are handled by the
        // subclass *before* this pipeline runs.
        const result = this._normalizeResult(mv);
        if (!result) {
            throw new NoViewFoundError('', route);
        }

        const language = this.languageResolver ? this.languageResolver.resolveLanguage(route) : '',
            theme = this.themeResolver ? this.themeResolver.resolveThemeName(route) : '',
            viewName = result.viewName;

        // Expose the negotiated language and theme to views and templates.
        applyNegotiatedLanguage(route, language);
        applyNegotiatedTheme(route, theme);

        let view: View | null = null;

        if (result.view) {
            // A realized view is authoritative: never re-resolve an instance
            // the handler built, even when a caller also assigned a name.
            view = result.view;
        } else if (viewName) {
            // Content negotiation reads per-call request data (Accept header,
            // path extension) from the platform projection of the route.
            view = await this._resolveViewName(viewName, language, this.getNegotiationRequest(route));
            if (!view) {
                throw new NoViewFoundError(viewName, route);
            }
            // Resolved views are owned by the resolver chain (cached
            // singletons) — never destroy them when replaced.
            this.#resolvedViews.add(view);
        } else {
            throw new NoViewFoundError(viewName ?? '', route);
        }

        if (likeApplicationContextAware(view)) {
            view.setApplicationContext(this.applicationContext);
        }

        // Document platforms (Node) write producer output themselves and
        // report `true`; fragment platforms (browser) keep the producer as a
        // view and render it into a target.
        if (!(likeProducerView(view) && (await this.renderDocument(view, result.model, route)))) {
            const viewTarget = await this._resolveViewTarget(result, route, viewName, view, language);
            await view.render(result.model, route, viewTarget ?? undefined);
        }

        await this.#activateView(view);
    }

    /**
     * Normalizes a handler result for the shared render pipeline.
     *
     * @param result - The raw handler result.
     * @returns The result as a {@link ModelAndView}, or `null` when it is
     *   neither a `ModelAndView` nor view-shaped (a plain object is a platform
     *   document result and never reaches this pipeline).
     */
    protected _normalizeResult(result: unknown): ModelAndView | null {
        if (result instanceof ModelAndView) {
            return result;
        }

        if (likeView(result)) {
            return new ModelAndView(result);
        }

        return null;
    }

    /**
     * Chooses the destination for one render pass.
     *
     * Precedence is strict and short-circuiting: an explicit result target,
     * then a route attribute, then the configured targeter chain, then the
     * platform fallback. Steps 1–2 validate their value so a stray string can
     * never reach a selector lookup; step 3 is skipped entirely — context
     * included — when no targeters are configured.
     *
     * @param result - The normalized result being rendered.
     * @param route - The route being rendered.
     * @param viewName - The logical view name, when the result carried one.
     * @param view - The view that will render.
     * @param language - The negotiated language.
     * @returns The chosen target, or `null` when the platform has none.
     */
    protected async _resolveViewTarget(
        result: ModelAndView,
        route: Route,
        viewName: string | null,
        view: View,
        language: string
    ): Promise<ViewTarget | null> {
        const explicitTarget = result.viewTarget;

        if (explicitTarget !== undefined) {
            if (likeViewTarget(explicitTarget)) {
                return explicitTarget;
            }
            logger.debug(`Ignoring a non-view-target result target on route "${route.path}"`);
        }

        const attributeTarget = route.attributes?.[VIEW_TARGET_ATTRIBUTE];

        if (attributeTarget !== undefined) {
            if (likeViewTarget(attributeTarget)) {
                return attributeTarget;
            }
            logger.debug(`Ignoring a non-view-target route attribute on route "${route.path}"`);
        }

        const targeters = this.viewTargeters,
            length = targeters?.length ?? 0;

        if (length > 0) {
            const context: ViewTargetingContext = {
                route,
                viewName,
                view,
                model: result.model,
                language,
            };

            for (let index = 0; index < length; index++) {
                // oxlint-disable-next-line no-await-in-loop -- targeters run in priority order with first-match-wins; parallelizing would execute every targeter and change which destination wins.
                const target = await targeters[index].resolveViewTarget(context);
                if (target) {
                    return target;
                }
            }
        }

        return this.getFallbackViewTarget(route);
    }

    /**
     * The platform's default destination when no targeter chooses one.
     *
     * The base implementation reads the application's registered
     * {@link VIEW_TARGET}, which is byte-identical to the pre-targeter
     * pipeline.
     *
     * @param _route - The route being rendered.
     * @returns The fallback target, or `null` when none is registered.
     */
    protected getFallbackViewTarget(_route: Route): ViewTarget | null {
        return this.applicationContext?.getValue(VIEW_TARGET) ?? null;
    }

    /**
     * Writes a whole response document for a {@link ProducerView}.
     *
     * The base implementation declines (`false`), so fragment platforms render
     * producer views into a target. Document platforms (Node) write the
     * render result and return `true`.
     *
     * @param _view - The producing view.
     * @param _model - The model to render.
     * @param _route - The route being rendered.
     * @returns `true` when the document was written and rendering is complete.
     */
    protected async renderDocument(_view: ProducerView, _model: unknown, _route: Route): Promise<boolean> {
        return false;
    }

    /**
     * The request object handed to view resolution for content negotiation.
     *
     * The base returns the route, whose headers the browser adapter populates.
     * Node overrides this to project the raw server request headers onto the
     * route without mutating it.
     *
     * @param route - The route being rendered.
     * @returns The negotiation request.
     */
    protected getNegotiationRequest(route: Route): unknown {
        return route;
    }

    /**
     * Records the active view and destroys the handler-created view it
     * replaces.
     *
     * @param view - The view that just rendered.
     */
    async #activateView(view: View): Promise<void> {
        const previousView = this.#activeView;
        this.#activeView = view;

        if (
            previousView &&
            previousView !== view &&
            this.#isDestroyableView(previousView) &&
            !this.#resolvedViews.has(previousView)
        ) {
            try {
                await previousView.destroy();
            } catch {
                // cleanup failures should not fail route rendering
            }
        }
    }

    /**
     * Processes a handler error by attempting to resolve it with registered error resolvers.
     * @param route - The current route.
     * @param handler - The handler that caused the error.
     * @param error - The error that occurred.
     * @returns A {@link ModelAndView} if the error was resolved; when every resolver
     * declines, the original error is rethrown so `completeHandle` interceptors
     * observe the handler failure rather than a synthetic TypeError.
     * @throws The original handler error when no resolver handles it.
     */
    protected _processHandlerError(route: Route, handler: object | null, error: Error): ModelAndView | null {
        // Handle the case where handler might be null
        const safeHandler = handler || {};

        for (const resolver of this.errorResolvers) {
            const mav = resolver.resolveError(route, safeHandler, error);
            if (mav) {
                if (!mav.view && !mav.viewName) {
                    mav.viewName = this.defaultViewName;
                }
                return mav;
            }
        }

        // No resolver claimed the error: surface the original failure (same
        // object, stack and `cause` intact) instead of a synthetic TypeError.
        throw error;
    }

    /**
     * Resolves a view name into a {@link View} object using registered view resolvers.
     * @param viewName - The name of the view to resolve.
     * @param language - The language to use for view resolution.
     * @param request - The request/route carrying negotiation data for this resolution.
     * @returns A Promise that resolves to the {@link View} object, or `null` if not found.
     */
    protected async _resolveViewName(viewName: string, language: string, request?: unknown): Promise<View | null> {
        let index = 0,
            view: View | null = null;
        const length = this.viewResolvers.length;

        for (; index < length; index++) {
            // oxlint-disable-next-line no-await-in-loop -- resolvers run in priority order with first-match-wins; parallelizing would execute every resolver and change which view wins.
            view = await this.viewResolvers[index].resolveViewName(viewName, language, request);
            if (view) {
                return view;
            }
        }

        return view;
    }

    /**
     * Applies the default view name to the {@link ModelAndView} if no view is already set.
     * @param route - The current route.
     * @param mv - The {@link ModelAndView} to apply the default view name to.
     */
    #applyDefaultViewName(route: Route, mv: ModelAndView) {
        // Only real ModelAndView returns get a default view name — a plain object
        // return is a JSON API response and must not be mutated with view metadata.
        if (mv instanceof ModelAndView && !mv.hasView) {
            const defaultViewName = this.getDefaultViewName(route);
            if (defaultViewName) {
                mv.viewName = defaultViewName;
            }
        }
    }

    /**
     * Processes the result of the dispatch operation, handling errors and rendering the view.
     * @param route - The current route.
     * @param mappedHandler - The mapped route handler execution chain.
     * @param mv - The {@link ModelAndView} produced by the handler.
     * @param error - Any error that occurred during dispatch.
     */
    private async _processDispatchResult(
        route: Route,
        mappedHandler: RouteHandlerExecutionChain | null,
        mv: ModelAndView | null,
        error: Error | null
    ): Promise<void> {
        let dispatchError = error,
            // A successful render already produced the response, so a lingering
            // dispatch error (interceptors still observe the original handler
            // failure) must not be recorded as unhandled.
            rendered = false;

        if (dispatchError) {
            const handler = mappedHandler instanceof RouteHandlerExecutionChain ? mappedHandler.handler : null;
            try {
                mv = this._processHandlerError(route, handler as object | null, dispatchError);
            } catch (err) {
                dispatchError = err as Error;
            }
        }

        if (mv) {
            try {
                await this.render(mv, route);
                rendered = true;
            } catch (err) {
                dispatchError = err as Error;
            }
        }

        await mappedHandler?.triggerCompleteHandle(route, dispatchError ?? undefined);

        // DSV-B1: the dispatcher must not reject `dispatch()` (browser callers
        // invoke it fire-and-forget), so record the failure that remained after
        // `completeHandle` for the platform adapter to finalize. A resolved
        // error view or a completed streaming view already produced a response,
        // so only record when nothing rendered.
        if (dispatchError && !rendered) {
            setDispatchError(route, dispatchError);
        }
    }
}

/**
 * * Developer Notes
 * ? Should abstract classes be created?
 * Two abstract classes could be derived from AbstractDispatcher, an AbstractRouteDispatcher and an AbstractRouteRenderer. Then AbstractDispatcher would extend those two classes and provide
 * an implementation of _processDispatchResult which would unify the two abstract classes.
 *
 * ? Should EventEmitter be used?
 * There should either be an Event-based implementation of Dispatcher that mixes in AsEventEmitter or that should be intrinsic to AbstractDispatcher itself. This would allow Dispatcher to emit
 * lifecycle events similar to today's sysytem. There could even be an event-based implementation of RouteHandlerInterceptors; however currently if a RouteHandlerInterceptor preHandle returns false, handler
 * execution stops. That may not be possible with an event based system without enhancements to Emitter.
 */
