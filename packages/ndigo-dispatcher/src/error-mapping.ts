/**
 * Error-to-resolution mappings.
 *
 * Maps thrown errors to status codes, views, or problem details so the
 * dispatcher can render a consistent error response.
 *
 * @example
 * ```ts
 * class UserController {
 *     @errorMapping(IllegalStateError)
 *     handle() { return null; }
 * }
 * ```
 */

import '@tsmetadata/polyfill';
import { Constructable, classAnnotation, makeMethodDiscoverable, methodAnnotation } from '@ndigo/core';
import { isNotNil } from '@ndigo/util/types';

function _hasFunction(key: string, obj: unknown): boolean {
    if (obj == null) return false;
    // Arbitrary structured input: reflect the property generically after the nil guard
    const prop = (obj as Record<string, unknown>)[key];
    return prop instanceof Function || Object.prototype.toString.call(prop) === '[Function]';
}

const { assign } = Object;

/**
 * The `error:handler` handle: the `@errorHandler` decorator writes it, the
 * utility object and `likeErrorHandler` read it.
 */
const errorHandlerSpec = classAnnotation<true>('error:handler', { advised: false });

/**
 * Invoked via the `errorHandler` decorator.
 */
function errorHandlerDecorator(target: unknown, context: ClassDecoratorContext): void {
    errorHandlerSpec(true)(target, context);
}

/**
 * Get error handler status
 */
const getErrorHandler = (target: unknown): boolean => {
    return errorHandlerSpec.has(target);
};

/**
 * Check if target has error handler metadata
 */
const hasErrorHandler = (target: unknown): boolean => {
    return getErrorHandler(target);
};

/**
 * The `error:mapping` handle: `@errorMapping` writes the per-method value.
 */
const errorMappingSpec = methodAnnotation<Constructable<Error>[]>('error:mapping', { advised: false });

/**
 * Invoked via the `errorMapping` decorator.
 */
function errorMappingDecorator(errorClass: Constructable<Error> | Constructable<Error>[] = Error) {
    return function (target: unknown, context: ClassMethodDecoratorContext): void {
        const errors = Array.isArray(errorClass) ? errorClass : [errorClass];
        errorMappingSpec(errors)(target as Function, context);

        // Make the method enumerable where it is declared so `Object.keys`
        // and for...in discovery find base-class-declared methods too.
        context.addInitializer(function (this: unknown) {
            makeMethodDiscoverable(this as object, context.name);
        });
    };
}

/**
 * Get error mapping for a method
 */
const getErrorMapping = (target: unknown, propertyKey: string | symbol): Constructable<Error>[] => {
    // The declared type predates the handle; an absent mapping reads as
    // `undefined` at runtime and `hasErrorMapping` is the presence probe.
    return errorMappingSpec.of(target, propertyKey) as Constructable<Error>[];
};

/**
 * Check if method has error mapping
 */
const hasErrorMapping = (target: unknown, propertyKey: string | symbol): boolean => {
    return errorMappingSpec.has(target, propertyKey);
};

/**
 * `errorHandler` is a decorator and a utility object for managing error handler classes.
 * When used as a decorator (the `errorHandler` decorator), it marks a class as an error handler.
 * It also provides `get` and `has` methods to query the error handler status of a class.
 *
 * @example
 * ```typescript
 * @errorHandler()
 * class MyErrorHandler {}
 *
 * const isHandler = errorHandler.has(MyErrorHandler);
 * ```
 */
export const errorHandler = assign(errorHandlerDecorator, {
    get: getErrorHandler,
    has: hasErrorHandler,
});

const constructorIsErrorHandler = (value: unknown): boolean => {
    if (typeof value !== 'object' || value === null || !('constructor' in value)) {
        return false;
    }
    return hasErrorHandler(value.constructor);
};
const _isConstructorErrorHandler = (value: unknown): boolean =>
    _hasFunction('constructor', value) && constructorIsErrorHandler(value);

/**
 * Checks if a given target object or its constructor is an error handler.
 * An object is considered an error handler if it has the the `errorHandler` decorator metadata
 * or if its constructor has the the `errorHandler` decorator metadata.
 *
 * @param target - The object to check.
 * @returns `true` if the target or its constructor is an error handler, `false` otherwise.
 */
export const likeErrorHandler = (target: unknown): boolean =>
    isNotNil(target) && (hasErrorHandler(target) || _isConstructorErrorHandler(target));

/**
 * Export errorMapping with utility methods
 */
export const errorMapping = assign(errorMappingDecorator, {
    get: getErrorMapping,
    has: hasErrorMapping,
});
