import { describe, test, expect } from 'vitest';
import { ModelAndView } from '../src/model-and-view';
import { type ProducerView, type RenderResult, type View, type ViewTarget } from '@ndigo/view';
import type { Route } from '@ndigo/router';

class TestView implements View {
    mediaType = null;
    async render(): Promise<void> {
        // Shape only.
    }
}

/** The errors guide's custom-envelope pattern as a bare `implements ProducerView`. */
class TestProducerView implements ProducerView {
    readonly #status: number;
    readonly #body: unknown;

    constructor(status: number, body: unknown) {
        this.#status = status;
        this.#body = body;
    }

    async renderTo(_model: unknown, _route: Route): Promise<RenderResult> {
        return {
            status: this.#status,
            headers: { 'Content-Type': 'application/problem+json' },
            body: JSON.stringify(this.#body),
        };
    }
}

class NullableView extends ModelAndView {
    constructor() {
        super('placeholder');
        this.viewName = null;
    }
}

const target = (): ViewTarget => ({
    prepare: () => undefined,
    commit: () => undefined,
    clear: () => undefined,
});

describe('ModelAndView', () => {
    test('it should initialize from a view name', () => {
        const mav = new ModelAndView('home');

        expect(mav.viewName).toBe('home');
        expect(mav.view).toBeNull();
        expect(mav.hasView).toBe(true);
    });

    test('it should initialize with model data', () => {
        const model = { foo: 'bar' };
        const mav = new ModelAndView('home', model);

        expect(mav.model).toBe(model);
    });

    test('it should accept a model declared as an interface', () => {
        interface AdminPageModel {
            title: string;
            count: number;
        }
        const model: AdminPageModel = { title: 'Admin', count: 2 };
        const mav = new ModelAndView('admin', model);

        expect(mav.model).toBe(model);
    });

    test('it should accept an array model for array-shaped views', () => {
        const messages = [{ version: '1.0', createSurface: { surfaceId: 's1' } }];
        const mav = new ModelAndView('a2ui', messages);

        expect(mav.model).toBe(messages);
    });

    test('it should expose Symbol.toStringTag with view name', () => {
        const mav = new ModelAndView('dashboard');

        expect(Object.prototype.toString.call(mav)).toContain('ModelAndView:dashboard');
    });

    test('it should treat a realized view as authoritative and leave the name unset', () => {
        const view = new TestView();
        const mav = new ModelAndView(view);

        expect(mav.view).toBe(view);
        // A realized view must never be re-resolved, even if some view class
        // sets `name`: before this fix the name was copied here and the
        // resolver chain silently replaced the instance the handler built.
        expect(mav.viewName).toBeNull();
        expect(mav.hasView).toBe(true);
    });

    test('it should accept an explicit view target', () => {
        const viewTarget = target();
        const mav = new ModelAndView('footer', null, { viewTarget });

        expect(mav.viewTarget).toBe(viewTarget);
    });

    test('it should report hasView correctly when neither a view nor a name is set', () => {
        const mav = new NullableView();

        // `typeof null === 'object'`, so a `typeof` probe reported `true`
        // here and defeated `_applyDefaultViewName`.
        expect(mav.hasView).toBe(false);
    });

    test('it should report hasView for a view instance', () => {
        const mav = new ModelAndView(new TestView());

        expect(mav.hasView).toBe(true);
    });

    test('it accepts a bare ProducerView', () => {
        const producer = new TestProducerView(409, { detail: 'stale incident' });
        const mav = new ModelAndView(producer);

        // The errors guide's custom-envelope pattern: a resolver returns a
        // producer view carrying the whole response document, and the
        // dispatcher writes it through the document lane.
        expect(mav.view).toBe(producer);
        expect(mav.hasView).toBe(true);
    });
});
