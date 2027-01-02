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

import { Null, likeClientProblem } from '@ndigo/core';
import { ViewTarget, likeProducerView, likeView } from '@ndigo/view';
import type { ProducerView, View, ViewResolver } from '@ndigo/view';
import { Route, applyNegotiatedLanguage, applyNegotiatedTheme } from '@ndigo/router';
import { $aware } from '@ndigo/factory';
import { like } from '@ndigo/util/types';
import { ApplicationContext, likeApplicationContextAware } from '@ndigo/context';
import { VIEW_TARGET } from './context-tokens';
import { setDispatchError } from './dispatch-error';
import { resolveViewTarget } from './_dispatcher-view-target';

import { NoHandlerFoundError, NoViewFoundError, ViewRenderError } from './error';
import { assertUniqueViewName, viewResolverLabel } from './_view-resolver-diagnostics';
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
 * Interface for rendering a handler result.
 *
 * @example
 * ```ts
 * const renderer: RouteRenderer = dispatcher;
 * await renderer.render(mv, route);
 * ```
 */
export interface RouteRenderer {
    /**
     * Renders the given handler result for the specified route.
     * @param mv - The handler result (a {@link ModelAndView} or a platform result shape).
     * @param route - The route associated with the result.
     */
    render(mv: unknown, route: Route): Promise<void>;
}

export * from './dispatch-error';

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
    #activeView: View | ProducerView | null = null;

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

    /** The resolver that produced each resolved view, for failure attribution. */
    readonly #viewOwners = new WeakMap<
        View | ProducerView,
        { readonly resolver: ViewResolver; readonly index: number; readonly chainLength: number }
    >();

    /**
     * Returns the string tag for this dispatcher.
     */
    get [Symbol.toStringTag](): string {
        return 'AbstractDispatcher';
    }

    #isDestroyableView(view: View | ProducerView): view is View & { destroy(): void | Promise<void> } {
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
            result: unknown = null;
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

            // No mapping matched: the mapping strategy hands back an empty
            // fallback chain so interceptor-only concerns could run. When no
            // interceptor finalized it, treat it as an unhandled route — do
            // NOT enter handler-adapter/error resolution (which would turn a
            // pass-through OPTIONS preflight into a 500); the platform adapter
            // writes its documented 404 fallback.
            const handler = mappedHandler.handler;
            if (handler === undefined || handler === null || Object.keys(handler).length === 0) {
                await this._processDispatchResult(route, mappedHandler, null, null);
                return;
            }

            const handlerAdapter: RouteHandlerAdapter = this.getHandlerAdapter(handler);

            result = await handlerAdapter.handle(route, mappedHandler.handler);
            this.#applyDefaultViewName(route, result);
            // The legacy postHandle contract types its third argument as a
            // ModelAndView; plain handler results flow through it unchanged.
            await mappedHandler.applyPostHandle(route, result as ModelAndView);
            result = await mappedHandler.applyTransformResult(route, result);
            this.#applyDefaultViewName(route, result);
        } catch (error) {
            dispatchError = error as Error;
        }

        await this._processDispatchResult(route, mappedHandler ?? null, result, dispatchError);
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
    async render(mv: unknown, route: Route): Promise<void> {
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

        let view: View | ProducerView | null = null;
        let resolvedBy:
            | { readonly resolver: ViewResolver; readonly index: number; readonly chainLength: number }
            | undefined;

        if (result.view) {
            // A realized view is authoritative: never re-resolve an instance
            // the handler built, even when a caller also assigned a name.
            // Producer views ride the document lane below.
            view = result.view;
        } else if (viewName) {
            // Content negotiation reads per-call request data (Accept header,
            // path extension) from the platform projection of the route.
            view = await this._resolveViewName(viewName, language, this.getNegotiationRequest(route));
            if (!view) {
                throw new NoViewFoundError(viewName, route);
            }
            resolvedBy = this.#viewOwners.get(view);
            // Resolved views are owned by the resolver chain (cached
            // singletons) — never destroy them when replaced.
            this.#resolvedViews.add(view);
        } else {
            throw new NoViewFoundError(viewName ?? '', route);
        }

        if (likeApplicationContextAware(view)) {
            view.setApplicationContext(this.applicationContext);
        }

        try {
            // Document platforms (Node) write producer output themselves and
            // report `true`; fragment platforms (browser) keep the producer as a
            // view and render it into a target.
            if (!(likeProducerView(view) && (await this.renderDocument(view, result.model, route)))) {
                // A producer that reached this branch declined the document lane,
                // so it is also a fragment View (an `AbstractView` subclass) —
                // bare producers have no fragment render to call.
                const fragmentView = view as View;
                const viewTarget = await this._resolveViewTarget(result, route, viewName, fragmentView, language);
                await fragmentView.render(result.model, route, viewTarget ?? undefined);
            }
        } catch (error) {
            // A render failure in a multi-resolver chain names the resolver
            // that claimed the view, so a namespace collision is not an
            // unrelated template error. Client-classified view errors keep
            // their own status and identity.
            if (resolvedBy !== undefined && resolvedBy.chainLength > 1 && !likeClientProblem(error)) {
                throw new ViewRenderError(
                    viewName ?? '',
                    viewResolverLabel(resolvedBy.resolver, resolvedBy.index),
                    error
                );
            }
            throw error;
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
        return resolveViewTarget(
            {
                viewTargeters: this.viewTargeters,
                fallback: (r) => this.getFallbackViewTarget(r),
            },
            result,
            route,
            viewName,
            view,
            language
        );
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
    async #activateView(view: View | ProducerView): Promise<void> {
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
    protected async _processHandlerError(
        route: Route,
        handler: object | null,
        error: Error
    ): Promise<ModelAndView | null> {
        // Handle the case where handler might be null
        const safeHandler = handler || {};

        for (const resolver of this.errorResolvers) {
            // Awaiting every resolution keeps the chain async-capable: a
            // mapped `@errorMapping` handler may be async (its promise is
            // awaited inside the resolver), while sync resolvers are
            // unaffected — awaiting a plain value is a no-op.
            // oxlint-disable-next-line no-await-in-loop -- resolvers form an ordered chain where the first claim wins; a later resolver must not run early or in parallel.
            const mav = await resolver.resolveError(route, safeHandler, error);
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
        const resolvers = this.viewResolvers,
            length = resolvers.length;
        if (length > 1) assertUniqueViewName(resolvers, viewName);

        for (; index < length; index++) {
            const resolver = resolvers[index];
            // oxlint-disable-next-line no-await-in-loop -- resolvers run in priority order with first-match-wins; parallelizing would execute every resolver and change which view wins.
            view = await resolver.resolveViewName(viewName, language, request);
            if (view) {
                this.#viewOwners.set(view, { resolver, index, chainLength: length });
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
    #applyDefaultViewName(route: Route, mv: unknown) {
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
        mv: unknown,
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
                mv = await this._processHandlerError(route, handler as object | null, dispatchError);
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
