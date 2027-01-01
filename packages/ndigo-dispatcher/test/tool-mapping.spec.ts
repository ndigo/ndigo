/**
 * `@toolMapping` metadata: storage, defaults, and validation.
 */
import { describe, expect, it } from 'vitest';
import { defaultToolName, getToolMapping, getToolMappingUI, toolMapping } from '../src/tool-mapping';

describe('@toolMapping', () => {
    it('records method metadata on the class', () => {
        class Controller {
            @toolMapping({ name: 'get_order', description: 'Get one order', readOnly: true })
            getOrder(): void {}

            plain(): void {}
        }

        expect(getToolMapping(Controller, 'getOrder')).toEqual({
            name: 'get_order',
            description: 'Get one order',
            readOnly: true,
        });
        expect(getToolMapping(Controller, 'plain')).toBeUndefined();
    });

    it('reads metadata from an instance', () => {
        class Controller {
            @toolMapping()
            run(): void {}
        }

        expect(getToolMapping(new Controller(), 'run')).toEqual({});
    });

    it('validates and stores the MCP Apps resource URI and tool visibility', () => {
        expect(() => toolMapping({ ui: 'https://example.test/app' })).toThrow(/ui:\/\//u);
        expect(() => toolMapping({ ui: 'ui://' })).toThrow(/ui:\/\//u);
        expect(() => toolMapping({ ui: 'ui://orders/catalogue' })).not.toThrow();
        expect(() => toolMapping({ ui: { resourceUri: 'ui://orders/catalogue', visibility: ['app'] } })).not.toThrow();
        expect(() =>
            toolMapping({ ui: { resourceUri: 'ui://orders/catalogue', visibility: ['admin' as never] } })
        ).toThrow(/visibility must be a non-empty array/u);
        expect(() => toolMapping({ ui: { resourceUri: 'ui://orders/catalogue', visibility: [] } })).toThrow(
            /visibility must be a non-empty array/u
        );
        // SEP-1865 keeps CSP/permissions on the UI resource, not the tool link.
        expect(() =>
            toolMapping({
                ui: { resourceUri: 'ui://orders/catalogue', csp: {} } as never,
            })
        ).toThrow(/ui\.csp is SEP-1865 resource metadata/u);

        class Controller {
            @toolMapping({ ui: 'ui://orders' })
            render(): void {}

            @toolMapping({ ui: { resourceUri: 'ui://orders/catalogue', visibility: ['app'] } })
            appOnly(): void {}
        }
        expect(getToolMapping(Controller, 'render')).toEqual({ ui: 'ui://orders' });
        expect(getToolMapping(Controller, 'appOnly')).toEqual({
            ui: { resourceUri: 'ui://orders/catalogue', visibility: ['app'] },
        });
        expect(getToolMappingUI(getToolMapping(Controller, 'render') ?? {})).toEqual({
            resourceUri: 'ui://orders',
        });
        expect(getToolMappingUI(getToolMapping(Controller, 'appOnly') ?? {})).toEqual({
            resourceUri: 'ui://orders/catalogue',
            visibility: ['app'],
        });
    });

    it('rejects a non-snake-case tool name at decoration time', () => {
        expect(() => toolMapping({ name: 'GetOrder' })).toThrow(/snake_case/u);
        expect(() => toolMapping({ name: 'get-order' })).toThrow(/snake_case/u);
        expect(() => toolMapping({ name: '9order' })).toThrow(/snake_case/u);
        expect(() => toolMapping({ name: 'get_order' })).not.toThrow();
    });

    it('validates and stores secret result paths', () => {
        expect(() => toolMapping({ secret: [''] })).toThrow(/secret paths/u);
        expect(() => toolMapping({ secret: ['a b'] })).toThrow(/secret paths/u);
        expect(() => toolMapping({ secret: ['1bad'] })).toThrow(/secret paths/u);
        expect(() => toolMapping({ secret: ['accessToken', 'profile.number'] })).not.toThrow();

        class Controller {
            @toolMapping({ secret: ['accessToken'] })
            login(): void {}
        }
        expect(getToolMapping(Controller, 'login')).toEqual({ secret: ['accessToken'] });
    });

    it('records the consequential hint and rejects a read-only contradiction', () => {
        class Controller {
            @toolMapping({ name: 'delete_order', consequential: true })
            deleteOrder(): void {}
        }
        expect(getToolMapping(Controller, 'deleteOrder')).toEqual({ name: 'delete_order', consequential: true });

        expect(() => toolMapping({ readOnly: true, consequential: true })).toThrow(/readOnly and consequential/u);
        expect(() => toolMapping({ readOnly: true, consequential: false })).not.toThrow();
    });

    it('derives the default snake_case tool name', () => {
        expect(defaultToolName('getOrder')).toBe('get_order');
        expect(defaultToolName('lookupOrder2')).toBe('lookup_order2');
        expect(defaultToolName('2lookup')).toBe('tool_2lookup');
    });
});
