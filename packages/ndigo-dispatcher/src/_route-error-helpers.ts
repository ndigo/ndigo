/**
 * Shared prototype-chain and handler-method lookup helpers for route error resolvers.
 */
import { ErrorHandlerMethod } from './route-handler-method';
import { errorMapping } from './error-mapping';

const { getPrototypeOf } = Reflect,
    { keys } = Object;

/**
 * Collects the class names along an error's constructor prototype chain,
 * most-derived first (the error's own class, then each base class), skipping
 * anonymous mixin frames. Used to match an error against mappings keyed by any
 * of its ancestor class names.
 *
 * @param error - The thrown error.
 * @returns The non-empty class names, subclass before base.
 */
export const collectErrorClassNames = (error: Error): string[] => {
    const names: string[] = [];
    let ctor: unknown = error.constructor;
    while (typeof ctor === 'function' && ctor !== Function.prototype) {
        const name = ctor.name;
        if (name) names.push(name);
        const parent: unknown = Object.getPrototypeOf(ctor);
        if (parent === Function.prototype || parent === null) break;
        ctor = parent;
    }
    return names;
};

/**
 * Returns the depth (0 = the error's own class) of the first class along the
 * error's prototype chain whose name *contains* the mapping key, or `-1` when
 * no class matches. Mirrors the `SimpleMappingExceptionResolver` depth
 * search so the most specific (deepest) substring mapping wins.
 *
 * @param mapping - The substring mapping key.
 * @param error - The thrown error.
 * @returns The matched depth, or `-1`.
 */
export const errorClassMatchDepth = (mapping: string, error: Error): number => {
    let ctor: unknown = error.constructor,
        depth = 0;
    while (typeof ctor === 'function' && ctor !== Function.prototype) {
        if (ctor.name.includes(mapping)) return depth;
        const parent: unknown = Object.getPrototypeOf(ctor);
        if (parent === Function.prototype || parent === null) break;
        ctor = parent;
        depth++;
    }
    return -1;
};

export const getErrorHandlerMethodForError = function (errorHandler: object, error: Error): ErrorHandlerMethod | null {
    // Match by class-name chain, not `instanceof`: the core error contract
    // moves errors across package boundaries by shape, so a duplicate copy
    // of the error's package (same class names, different constructors)
    // still matches its mapping. The chain is most-derived first, so a
    // subclass matches a mapping keyed on its base.
    const errorClassNames = collectErrorClassNames(error);
    // Walk the whole prototype chain: a base-class-declared error handler
    // is an own enumerable property of the base prototype, not of the
    // instance's immediate prototype. Each key is checked once, at the
    // nearest prototype level where it is declared.
    let errorHandlerPrototype: object | null = getPrototypeOf(errorHandler) as object | null;
    const checkedKeys = new Set<string>();
    while (errorHandlerPrototype !== null) {
        const handlerKeys = keys(errorHandlerPrototype),
            length = handlerKeys.length;
        for (let index = 0; index < length; index++) {
            const key = handlerKeys[index];
            if (checkedKeys.has(key)) {
                continue;
            }
            checkedKeys.add(key);
            if (errorMapping.has(errorHandler, key)) {
                const errorClasses = errorMapping.get(errorHandler, key);
                if (errorClasses.some((errorClass) => errorClassNames.includes(errorClass.name))) {
                    return new ErrorHandlerMethod(errorHandler, key);
                }
            }
        }
        errorHandlerPrototype = getPrototypeOf(errorHandlerPrototype) as object | null;
    }

    return null;
};
