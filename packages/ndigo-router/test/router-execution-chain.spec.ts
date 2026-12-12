/**
 */
import { describe, test, expect, vi } from 'vitest';
import RouterExecutionChain from '../src/router-execution-chain';
import { PathRoute } from '../src/path-route';
import { RouterInterceptor } from '../src/router-interceptor';

describe('RouterExecutionChain', () => {
    test('it should create an empty chain by default', () => {
        const chain = new RouterExecutionChain();
        expect(chain.interceptors).toEqual([]);
        expect(chain.interceptorIndex).toBe(-1);
        expect(Object.prototype.toString.call(chain)).toContain('RouterExecutionChain');
    });

    test('it should add interceptors from array constructor', () => {
        const first: RouterInterceptor = { preHandle: () => true };
        const second: RouterInterceptor = { preHandle: () => true };
        const chain = new RouterExecutionChain([first, second]);

        expect(chain.interceptors.length).toBe(2);
    });

    test('it should copy interceptors from another chain', () => {
        const first: RouterInterceptor = { preHandle: () => true };
        const source = new RouterExecutionChain([first]);
        const target = new RouterExecutionChain(source);

        expect(target.interceptors.length).toBe(1);
    });

    test('it should stop pre-handle execution when interceptor rejects', async () => {
        const first = vi.fn(() => true);
        const second = vi.fn(() => false);
        const third = vi.fn(() => true);
        const chain = new RouterExecutionChain([{ preHandle: first }, { preHandle: second }, { preHandle: third }]);

        const result = await chain.applyPreHandle(new PathRoute('/foo'));

        expect(result).toBe(false);
        expect(first).toHaveBeenCalledTimes(1);
        expect(second).toHaveBeenCalledTimes(1);
        expect(third).not.toHaveBeenCalled();
    });

    test('it should apply post-handle callbacks for all interceptors', async () => {
        const first = vi.fn();
        const second = vi.fn();
        const chain = new RouterExecutionChain([{ postHandle: first }, { postHandle: second }]);

        await chain.applyPostHandle(new PathRoute('/foo'));

        expect(first).toHaveBeenCalledTimes(1);
        expect(second).toHaveBeenCalledTimes(1);
    });

    test('it should unwind every interceptor whose pre-handle ran, including the rejecter', async () => {
        const accepted = vi.fn();
        const rejected = vi.fn();
        const neverRan = vi.fn();
        const chain = new RouterExecutionChain([
            { preHandle: () => true, afterCompletion: accepted },
            { preHandle: () => false, afterCompletion: rejected },
            { preHandle: () => true, afterCompletion: neverRan },
        ]);

        expect(await chain.applyPreHandle(new PathRoute('/foo'))).toBe(false);
        await chain.applyAfterCompletion(new PathRoute('/foo'));

        expect(accepted).toHaveBeenCalledTimes(1);
        expect(rejected).toHaveBeenCalledTimes(1);
        expect(neverRan).not.toHaveBeenCalled();
    });

    test('a rejection at the first interceptor still unwinds it', async () => {
        const first = vi.fn();
        const chain = new RouterExecutionChain([{ preHandle: () => false, afterCompletion: first }]);

        await chain.applyPreHandle(new PathRoute('/foo'));
        await chain.applyAfterCompletion(new PathRoute('/foo'));

        expect(first).toHaveBeenCalledTimes(1);
    });
});
