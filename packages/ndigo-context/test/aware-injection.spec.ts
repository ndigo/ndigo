/**
 * The declared aware-injection seam (AD-124): the marker dispatch reads the
 * owner's binding from the value's prototype chain and injects the token's
 * value behind the usual hasValue gate.
 */
import { describe, expect, test } from 'vitest';
import { ContextToken, AsAware, awareInjection, awareInjectionSpec } from '@ndigo/factory';

import { GenericApplicationContext } from '../src/context';
import { ApplicationContextAwareProcessor } from '../src/application-context-aware-processor';

const WIDGET = new ContextToken<{ name: string }>('widget');

class WidgetMixinHost extends AsAware(class {}) {
    widget: { name: string } | null = null;
    setWidget(widget: { name: string }): void {
        this.widget = widget;
    }
}

const AsWidgetAware = <T extends abstract new (...args: never) => object>(superclass: T) => {
    @awareInjection({ token: WIDGET, setter: 'setWidget' })
    class WidgetAware extends WidgetMixinHost {}
    return WidgetAware;
};

describe('aware-injection seam', () => {
    test('the marker reads through the prototype chain', () => {
        const service = new (AsWidgetAware(class {}))();
        expect(awareInjectionSpec.of(service)?.setter).toBe('setWidget');
        expect(awareInjectionSpec.of({})?.setter).toBeUndefined();
    });

    test('injects the bound token through the declared setter', () => {
        const context = new GenericApplicationContext('aware-seam');
        context.setValue(WIDGET, { name: 'gear' });
        const service = new (AsWidgetAware(class {}))();
        new ApplicationContextAwareProcessor(context).processBeforeInitialization('service', service);
        expect((service as WidgetMixinHost).widget).toEqual({ name: 'gear' });
    });

    test('skips silently when the token is unbound', () => {
        const context = new GenericApplicationContext('aware-seam-empty');
        const service = new (AsWidgetAware(class {}))();
        new ApplicationContextAwareProcessor(context).processBeforeInitialization('service', service);
        expect((service as WidgetMixinHost).widget).toBeNull();
    });

    test('leaves values without the marker untouched', () => {
        const context = new GenericApplicationContext('aware-seam-plain');
        context.setValue(WIDGET, { name: 'gear' });
        const plain = new WidgetMixinHost();
        new ApplicationContextAwareProcessor(context).processBeforeInitialization('plain', plain);
        expect(plain.widget).toBeNull();
    });
});
