/**
 * Declared annotations and their execution for Ndigo.
 *
 * Provides method interception, advice weaving, and interceptor ordering
 * for cross-cutting concerns.
 *
 * @example
 * ```ts
 * import { MethodInterceptorRegistry, weaveInstance } from '@ndigo/advice';
 *
 * class GreetingService {
 *     greeting(name: string): string {
 *         return `hello ${name}`;
 *     }
 * }
 *
 * const registry = new MethodInterceptorRegistry();
 * registry.add({ use: { invoke: (_invocation, next) => `[advised] ${String(next())}` } });
 *
 * const { instance, strategy } = weaveInstance(new GreetingService(), registry);
 * console.log(instance.greeting('ada')); // '[advised] hello ada'
 * console.log(strategy); // 'shadow'
 * ```
 */
export * from './argument-summary.js';
export * from './chain.js';
export * from './diagnostics.js';
export * from './interceptor.js';
export * from './matchers.js';
export * from './order.js';
export * from './plan.js';
export * from './processor.js';
export * from './proxy.js';
export * from './registry.js';
export * from './shadow.js';
export * from './weave.js';
export * from './wrapper.js';
