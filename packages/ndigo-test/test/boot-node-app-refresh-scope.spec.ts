/**
 * `bootNodeApp` mirrors boot's post-refresh pass: `@configurationProperties`
 * classes bind as `camelCaseName` entries (overwriting an existing entry of
 * that name), and `@refreshScope` classes rebind on `environment.refresh()`
 * exactly like real boot.
 */
import { describe, test, expect } from 'vitest';
import type { ConfigurableEnvironment } from '@ndigo/context';
import { configuration, entry, refreshScope } from '@ndigo/context';
import { configurationProperties, defaultValue, property } from '@ndigo/boot';
import { bootNodeApp } from '../src/index';

@configurationProperties('notifications')
@refreshScope
class NotificationConfig {
    static destroyedInstances = 0;
    static createdInstances = 0;

    @property('webhookUrl', String) @defaultValue('https://default.test/hook') webhookUrl!: string;

    constructor() {
        NotificationConfig.createdInstances += 1;
    }

    destroy(): void {
        NotificationConfig.destroyedInstances += 1;
    }
}

@configurationProperties('plain')
class PlainConfig {
    @property('name', String) @defaultValue('plain-default') name!: string;
}

describe('bootNodeApp configuration-properties pass', () => {
    test('binds @configurationProperties classes as camelCaseName entries', () => {
        const app = bootNodeApp([NotificationConfig, PlainConfig], {
            properties: { notifications: { webhookUrl: 'https://hooks.test/incidents' } },
        });
        try {
            const notifications = app.context.getValue<NotificationConfig>('notificationConfig');
            expect(notifications).toBeInstanceOf(NotificationConfig);
            expect(notifications.webhookUrl).toBe('https://hooks.test/incidents');

            const plain = app.context.getValue<PlainConfig>('plainConfig');
            expect(plain).toBeInstanceOf(PlainConfig);
            expect(plain.name).toBe('plain-default');
        } finally {
            app.close();
        }
    });

    test('rebinds @refreshScope classes on environment.refresh(); plain classes keep their snapshot', () => {
        NotificationConfig.destroyedInstances = 0;
        const app = bootNodeApp([NotificationConfig, PlainConfig], {
            properties: { notifications: { webhookUrl: 'https://first.test/hook' } },
        });
        try {
            const environment = app.context.environment as ConfigurableEnvironment;
            const first = app.context.getValue<NotificationConfig>('notificationConfig');
            const plain = app.context.getValue<PlainConfig>('plainConfig');
            expect(first.webhookUrl).toBe('https://first.test/hook');

            environment.getPropertySources().addFirst('spec:override', {
                notifications: { webhookUrl: 'https://second.test/hook' },
                plain: { name: 'plain-changed' },
            });
            environment.refresh();

            const rebound = app.context.getValue<NotificationConfig>('notificationConfig');
            expect(rebound).not.toBe(first);
            expect(rebound.webhookUrl).toBe('https://second.test/hook');
            // The previous refresh-scoped instance is torn down on rebind.
            expect(NotificationConfig.destroyedInstances).toBe(1);
            // Unmarked classes keep the boot-time instance (snapshot identity).
            expect(app.context.getValue<PlainConfig>('plainConfig')).toBe(plain);
            expect(plain.name).toBe('plain-default');
        } finally {
            app.close();
        }
    });

    test('the bound instance overwrites an existing @entry of the same name', () => {
        @configuration
        class ManualConfiguration {
            @entry()
            notificationConfig(): NotificationConfig {
                const manual = new NotificationConfig();
                manual.webhookUrl = 'https://manual.test/hook';
                return manual;
            }
        }

        const app = bootNodeApp([ManualConfiguration, NotificationConfig], {
            properties: { notifications: { webhookUrl: 'https://bound.test/hook' } },
        });
        try {
            // Boot's pass runs after refresh and overwrites the manual entry
            // with the environment-bound instance.
            const entryValue = app.context.getValue<NotificationConfig>('notificationConfig');
            expect(entryValue.webhookUrl).toBe('https://bound.test/hook');
        } finally {
            app.close();
        }
    });
});
