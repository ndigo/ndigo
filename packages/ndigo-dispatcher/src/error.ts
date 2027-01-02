/**
 * Dispatcher error types.
 */

import { FrameworkError } from '@ndigo/core';
import { ProblemTypes, ResponseStatuses } from '@ndigo/http';
import { Route } from '@ndigo/router';
import { isString } from '@ndigo/util/types';

const { defineProperty } = Reflect;

/**
 * Error thrown when no suitable handler is found for a given route.
 * This typically indicates a misconfiguration or an unhandled route.
 *
 * @example
 * ```ts
 * import { NoHandlerFoundError } from '@ndigo/dispatcher';
 * import { PathRoute } from '@ndigo/router';
 *
 * const error = new NoHandlerFoundError(new PathRoute('/missing'));
 *
 * console.log(error.message); // 'No handler found for route "missing"'
 * console.log(error.problemStatus?.code); // 404
 * ```
 */
export class NoHandlerFoundError extends FrameworkError {
    /** The route with no handler. */
    route!: Route;

    get [Symbol.toStringTag](): string {
        return 'NoHandlerFoundError';
    }

    constructor(route: Route) {
        /**
         * Creates an instance of NoHandlerFoundError.
         * @param route - The route for which no handler was found.
         */
        super(`No handler found for route "${route.path}"`, {
            disposition: 'client',
            problemStatus: ResponseStatuses.NOT_FOUND,
            problemType: ProblemTypes.notFound,
        });
        this.route = route;
    }
}

/**
 * Error thrown when a view cannot be resolved for a given view name and route.
 * This indicates that the specified view template or component could not be located.
 *
 * @example
 * ```ts
 * import { NoViewFoundError } from '@ndigo/dispatcher';
 * import { PathRoute } from '@ndigo/router';
 *
 * const error = new NoViewFoundError('orders/list', new PathRoute('/orders'));
 *
 * console.log(error.viewName); // 'orders/list'
 * console.log(error.problemStatus?.code); // 404
 * ```
 */
export class NoViewFoundError extends FrameworkError {
    /** The route whose view could not be resolved. */
    readonly route!: Route;
    /** The unresolved view name. */
    readonly viewName!: string;

    get [Symbol.toStringTag](): string {
        return 'NoViewFoundError';
    }

    constructor(viewName: string, route: Route) {
        super(`Could not resolve view with name "${viewName}" for route "${route.path}"`, {
            disposition: 'client',
            problemStatus: ResponseStatuses.NOT_FOUND,
            problemType: ProblemTypes.notFound,
        });
        this.route = route;
        this.viewName = viewName;
    }
}

/**
 * Error thrown when more than one view resolver statically claims the same
 * logical view name. Two resolvers on one chain would otherwise resolve
 * first-match-wins silently, so the earlier resolver would shadow the later.
 *
 * @example
 * ```ts
 * import { DuplicateViewNameError } from '@ndigo/dispatcher';
 *
 * const error = new DuplicateViewNameError('incident-triage', [
 *     'EJSViewResolver (resolver #1)',
 *     'ContentNegotiationViewResolver (resolver #2)',
 * ]);
 *
 * console.log(error.viewName); // 'incident-triage'
 * console.log(error.resolvers); // ['EJSViewResolver (resolver #1)', ...]
 * ```
 */
export class DuplicateViewNameError extends FrameworkError {
    /** The logical view name claimed by more than one resolver. */
    readonly viewName: string;
    /** The conflicting resolver labels, in chain order. */
    readonly resolvers: readonly string[];

    get [Symbol.toStringTag](): string {
        return 'DuplicateViewNameError';
    }

    /**
     * Creates an instance of DuplicateViewNameError.
     * @param viewName - The duplicated logical view name.
     * @param resolvers - Conflicting resolver labels, in chain order.
     */
    constructor(viewName: string, resolvers: readonly string[]) {
        super(
            `Duplicate view name "${viewName}" is claimed by ${resolvers.join(' and ')}; ` +
                'the earlier resolver wins and shadows the later one — rename the view/template or narrow the ' +
                "resolvers' viewNames allow-lists so each name has one owner"
        );
        this.viewName = viewName;
        this.resolvers = resolvers;
    }
}

/**
 * Error thrown when a resolved view fails to render. The message names the
 * logical view and the resolver that claimed it, so a namespace collision does
 * not surface as an unrelated template error.
 *
 * @example
 * ```ts
 * import { ViewRenderError } from '@ndigo/dispatcher';
 *
 * const error = new ViewRenderError('incident-triage', 'EJSViewResolver (resolver #1)', new Error('incident is not defined'));
 *
 * console.log(error.viewName); // 'incident-triage'
 * console.log(error.resolverName); // 'EJSViewResolver (resolver #1)'
 * console.log(error.cause); // Error('incident is not defined')
 * ```
 */
export class ViewRenderError extends FrameworkError {
    /** The logical view name that failed to render. */
    readonly viewName: string;
    /** The resolver label that claimed the view. */
    readonly resolverName: string;

    get [Symbol.toStringTag](): string {
        return 'ViewRenderError';
    }

    /**
     * Creates an instance of ViewRenderError.
     * @param viewName - The logical view name whose render failed.
     * @param resolverName - Label of the resolver that claimed the view.
     * @param cause - The original render failure.
     */
    constructor(viewName: string, resolverName: string, cause: unknown) {
        const reason = cause instanceof Error ? cause.message : String(cause);
        super(`View "${viewName}" claimed by ${resolverName} failed to render: ${reason}`, { cause });
        this.viewName = viewName;
        this.resolverName = resolverName;
    }
}

/**
 * An error that represents a failure to retrieve a required {@link Route|Route} property.
 *
 * @example
 * ```ts
 * import { RouteBindingError } from '@ndigo/dispatcher';
 * import { PathRoute } from '@ndigo/router';
 *
 * const error = new RouteBindingError(new PathRoute('/orders'), 'id');
 *
 * console.log(error.name); // 'id'
 * console.log(error.message); // 'Unable to bind "id" for route "orders"'
 * ```
 */
export class RouteBindingError extends FrameworkError {
    /** The route being bound, or `null` for message-only errors. */
    route!: Route | null;
    /** The property name that failed to bind. */
    name!: string;

    get [Symbol.toStringTag](): string {
        return 'RouteBindingError';
    }

    constructor(message: string);
    constructor(route: Route, name: string);
    constructor(routeOrMessage: Route | string, name?: string) {
        if (isString(routeOrMessage)) {
            super(routeOrMessage);
            this.route = null;
            this.name = '';
        } else {
            super(`Unable to bind "${name}" for route "${routeOrMessage.path}"`);
            this.route = routeOrMessage;
            this.name = name ?? '';
        }
    }
}

/**
 * Base error for method parameter binding issues.
 * Analogous to the request-binding error model.
 *
 * @example
 * ```ts
 * import { ParameterBindingError } from '@ndigo/dispatcher';
 *
 * const error = new ParameterBindingError("Cannot bind 'id'", 'id', 'findOne', 'OrdersController');
 *
 * console.log(error.parameterName); // 'id'
 * console.log(error.problemStatus?.code); // 400
 * ```
 */
export class ParameterBindingError extends FrameworkError {
    /** The parameter name, when known. */
    readonly parameterName!: string | null;
    /** The handler method name, when known. */
    readonly methodName!: string | null;
    /** The controller name, when known. */
    readonly controllerName!: string | null;

    get [Symbol.toStringTag](): string {
        return 'ParameterBindingError';
    }

    constructor(message: string, parameterName?: string, methodName?: string, controllerName?: string) {
        super(message, {
            disposition: 'client',
            problemStatus: ResponseStatuses.BAD_REQUEST,
            problemType: ProblemTypes.bindingFailed,
        });

        defineProperty(this, 'parameterName', {
            value: parameterName ?? null,
            configurable: false,
            enumerable: false,
            writable: false,
        });
        defineProperty(this, 'methodName', {
            value: methodName ?? null,
            configurable: false,
            enumerable: false,
            writable: false,
        });
        defineProperty(this, 'controllerName', {
            value: controllerName ?? null,
            configurable: false,
            enumerable: false,
            writable: false,
        });
    }
}

/**
 * Thrown when parameter mapping configuration is invalid.
 * This is a CONFIGURATION error (application startup time).
 *
 * @example
 * ```ts
 * import { InvalidParameterMappingError } from '@ndigo/dispatcher';
 *
 * const error = new InvalidParameterMappingError('@parameters is incompatible with the method', 'id', 'findOne');
 *
 * console.log(error.message); // '@parameters is incompatible with the method'
 * console.log(error.problemStatus?.code); // 400
 * ```
 */
export class InvalidParameterMappingError extends ParameterBindingError {
    get [Symbol.toStringTag](): string {
        return 'InvalidParameterMappingError';
    }

    constructor(message: string, parameterName?: string, methodName?: string, controllerName?: string) {
        super(message, parameterName, methodName, controllerName);
    }
}

/**
 * Thrown when a required parameter is missing from the request.
 * This is a RUNTIME error (request processing time).
 * Analogous to the missing-parameter binding error.
 *
 * @example
 * ```ts
 * import { MissingParameterError } from '@ndigo/dispatcher';
 *
 * const error = new MissingParameterError('id', 'path:variable', 'findOne');
 *
 * console.log(error.parameterType); // 'path:variable'
 * console.log(error.message); // "Required path:variable parameter 'id' is missing"
 * ```
 */
export class MissingParameterError extends ParameterBindingError {
    /** The parameter type (e.g. `query:value`). */
    readonly parameterType!: string | null;
    /** Whether the parameter was required. */
    readonly required!: boolean | null;

    get [Symbol.toStringTag](): string {
        return 'MissingParameterError';
    }

    constructor(
        parameterName: string,
        parameterType: string,
        methodName?: string,
        controllerName?: string,
        required: boolean = true
    ) {
        super(
            `Required ${parameterType} parameter '${parameterName}' is missing`,
            parameterName,
            methodName,
            controllerName
        );

        defineProperty(this, 'parameterType', {
            value: parameterType,
            configurable: false,
            enumerable: false,
            writable: false,
        });
        defineProperty(this, 'required', {
            value: required,
            configurable: false,
            enumerable: false,
            writable: false,
        });
    }
}

/**
 * Thrown when a parameter converter fails at runtime.
 * This is a RUNTIME error (request processing time).
 *
 * @example
 * ```ts
 * import { ParameterConversionError } from '@ndigo/dispatcher';
 *
 * const cause = new Error('not a number');
 * const error = new ParameterConversionError('page', 'query:value', cause);
 *
 * console.log(error.message); // "Failed to convert query:value parameter 'page': not a number"
 * console.log(error.problemStatus?.code); // 400
 * ```
 */
export class ParameterConversionError extends ParameterBindingError {
    /** The parameter type (e.g. `path:variable`). */
    readonly parameterType!: string | null;
    /** The conversion error that caused the failure. */
    readonly cause!: Error | null;

    get [Symbol.toStringTag](): string {
        return 'ParameterConversionError';
    }

    constructor(
        parameterName: string,
        parameterType: string,
        cause?: Error,
        methodName?: string,
        controllerName?: string
    ) {
        const causeMessage = cause?.message || 'Unknown conversion error';

        super(
            `Failed to convert ${parameterType} parameter '${parameterName}': ${causeMessage}`,
            parameterName,
            methodName,
            controllerName
        );

        defineProperty(this, 'parameterType', {
            value: parameterType,
            configurable: false,
            enumerable: false,
            writable: false,
        });

        defineProperty(this, 'cause', {
            value: cause ?? null,
            configurable: false,
            enumerable: false,
            writable: false,
        });
    }
}
