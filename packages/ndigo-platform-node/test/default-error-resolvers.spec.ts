/**
 * The default error-resolver chain as one export, and the errors guide's
 * ProducerView resolver pattern end to end.
 */
// @vitest-environment node
import { describe, test, beforeAll, afterAll, expect } from 'vitest';
import type { AddressInfo } from 'node:net';
import { MetadataConfigApplicationContext } from '@ndigo/context';
import {
    AbstractRouteErrorResolver,
    MetadataErrorResolver,
    ModelAndView,
    requestMapping,
    getMapping,
    type RouteErrorResolver,
} from '@ndigo/dispatcher';
import type { Route } from '@ndigo/router';
import { type ProducerView, type RenderResult } from '@ndigo/view';

import {
    createDefaultErrorResolvers,
    NodeLastResortErrorResolver,
    NodeParameterBindingErrorResolver,
} from '../src/index';
import { NodeAutoConfiguration } from '../src/node-auto-configuration';
import { NodeDispatcher } from '../src/node-dispatcher';
import { NodeHTTPServerAdapter } from '../src/node-http-server-adapter';
import { HTTPServer } from '../src/http-server';

describe('createDefaultErrorResolvers', () => {
    test('returns the platform chain in order, fresh per call', () => {
        const first = createDefaultErrorResolvers();
        const second = createDefaultErrorResolvers();

        expect(first).toHaveLength(3);
        expect(first[0]).toBeInstanceOf(NodeParameterBindingErrorResolver);
        expect(first[1]).toBeInstanceOf(MetadataErrorResolver);
        expect(first[2]).toBeInstanceOf(NodeLastResortErrorResolver);
        // Fresh instances per call — the resolvers carry context state.
        expect(first[0]).not.toBe(second[0]);
        expect(first[1]).not.toBe(second[1]);
    });
});

/** The guide's `DomainErrorView`: a bare `ProducerView` that writes the envelope. */
class DomainErrorView implements ProducerView {
    readonly #status: number;
    readonly #message: string;

    constructor(status: number, message: string) {
        this.#status = status;
        this.#message = message;
    }

    async renderTo(_model: unknown, _route: Route): Promise<RenderResult> {
        return {
            status: this.#status,
            headers: { 'Content-Type': 'application/problem+json' },
            body: JSON.stringify({ errors: { article: [this.#message] } }),
        };
    }
}

/** The guide's one-link resolver: extends the abstract, returns a producer view. */
class ArticleForbiddenError extends Error {
    constructor() {
        super('article forbidden');
    }
}

class DomainErrorResolver extends AbstractRouteErrorResolver {
    protected _resolveError(route: Route, _handler: object | null, error: Error): ModelAndView | null {
        if (!(error instanceof ArticleForbiddenError)) {
            return null;
        }
        return new ModelAndView(new DomainErrorView(403, 'forbidden'), null, {});
    }
}

@requestMapping('/api')
class ArticleController {
    @getMapping('/articles/:id')
    article(_id?: string): never {
        throw new ArticleForbiddenError();
    }
}

describe('the guide ProducerView pattern end to end', () => {
    let context: MetadataConfigApplicationContext;
    let server: HTTPServer;
    let base: string;

    beforeAll(async () => {
        context = new MetadataConfigApplicationContext('producer-error');
        context.register(NodeAutoConfiguration);
        context.setValue(ArticleController.name, new ArticleController());
        // Replace one link of the default chain: prepend the domain resolver
        // in front of it, built from the exported default list.
        const defaults = createDefaultErrorResolvers();
        context.setValue('errorResolvers', [new DomainErrorResolver(), ...defaults] satisfies RouteErrorResolver[]);
        context.refresh();

        const dispatcher = context.getValue<NodeDispatcher>('dispatcher');
        const adapter = new NodeHTTPServerAdapter(dispatcher);
        await adapter.listen(0, '127.0.0.1');
        const port = (adapter.server as unknown as { address: () => AddressInfo }).address().port;
        base = `http://127.0.0.1:${port}`;
        server = new HTTPServer(dispatcher, { adapter });
    });

    afterAll(async () => {
        await server?.close();
    });

    test('a producer-view ModelAndView renders the custom envelope', async () => {
        const res = await fetch(`${base}/api/articles/7`);
        expect(res.status).toBe(403);
        expect(res.headers.get('Content-Type')).toBe('application/problem+json');
        expect(await res.json()).toEqual({ errors: { article: ['forbidden'] } });
    });
});
