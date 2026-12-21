/**
 */
// @vitest-environment node
import { describe, test, beforeAll, afterAll, expect } from 'vitest';
import type { ApplicationContext } from '@ndigo/context';
import { requestMapping, getMapping } from '@ndigo/dispatcher';
import {
    bootNodeApp,
    bootNodeAppWithHooks,
    cachedBootNodeApp,
    installSynchronousAnimationFrames,
    releaseCachedNodeApp,
    MockHTTP,
} from '../src/index';

/**
 * Canonical usage: a real app context is booted once per suite (beforeAll) and
 * shared across tests. This is exactly how an app developer tests their
 * controllers through the real dispatcher, without a socket.
 */

@requestMapping('/math')
class MathController {
    @getMapping('/double')
    double(value = 2) {
        return { doubled: value * 2 };
    }

    @getMapping('/hello')
    hello() {
        return { message: 'hello' };
    }
}

describe('bootNodeApp + MockHTTP (canonical app test)', () => {
    let mockHTTP: MockHTTP;
    let close: () => void;

    beforeAll(() => {
        const app = bootNodeApp([MathController]);
        mockHTTP = new MockHTTP(app);
        close = app.close;
    });

    afterAll(() => {
        close();
    });

    test('GET /math/double dispatches through the real handler mapping', async () => {
        const res = await mockHTTP.get('/math/double').exec();
        expect(res.response.status).toBe(200);
        expect(res.json()).toEqual({ doubled: 4 });
    });

    test('a second route on the same shared context is served', async () => {
        const res = await mockHTTP.get('/math/hello').exec();
        expect(res.response.headers['content-type']).toContain('application/json');
        expect(res.json()).toEqual({ message: 'hello' });
    });
});

describe('bootNodeAppWithHooks', () => {
    test('runs beforeStart against the refreshed context and awaits it', async () => {
        const order: string[] = [];
        const app = await bootNodeAppWithHooks([MathController], {
            beforeStart: async (context) => {
                await Promise.resolve();
                context.setValue('migrated', true);
                order.push('hook');
            },
        });

        try {
            order.push('returned');
            expect(order).toEqual(['hook', 'returned']);
            expect(app.context.getValue('migrated')).toBe(true);
        } finally {
            app.close();
        }
    });

    test('closes the app and rethrows when beforeStart fails', async () => {
        let context: ApplicationContext | undefined;

        await expect(
            bootNodeAppWithHooks([MathController], {
                beforeStart: (booted) => {
                    context = booted;
                    throw new Error('migration failed');
                },
            })
        ).rejects.toThrow('migration failed');

        expect(context?.isActive).toBe(false);
    });

    test('boots without a hook', async () => {
        const app = await bootNodeAppWithHooks([MathController]);

        try {
            expect(app.dispatcher).toBeDefined();
        } finally {
            app.close();
        }
    });
});

describe('cachedBootNodeApp', () => {
    test('returns the same app for the same sources', () => {
        const a = cachedBootNodeApp([MathController]);
        const b = cachedBootNodeApp([MathController]);
        try {
            expect(b).toBe(a);
            expect(b.context).toBe(a.context);
        } finally {
            releaseCachedNodeApp([MathController]);
            releaseCachedNodeApp([MathController]);
        }
    });

    test('releasing all references removes the cached app', () => {
        const a = cachedBootNodeApp([MathController]);
        const b = cachedBootNodeApp([MathController]);
        expect(b).toBe(a);

        releaseCachedNodeApp([MathController]);
        releaseCachedNodeApp([MathController]);

        // Cache is cleared; a fresh boot creates a new app instance.
        const c = cachedBootNodeApp([MathController]);
        try {
            expect(c).not.toBe(a);
        } finally {
            releaseCachedNodeApp([MathController]);
        }
    });

    test('different sources do not collide', () => {
        @requestMapping('/other')
        class OtherController {
            @getMapping('/')
            index() {
                return { ok: true };
            }
        }

        const a = cachedBootNodeApp([MathController]);
        const b = cachedBootNodeApp([OtherController]);
        try {
            expect(b).not.toBe(a);
        } finally {
            releaseCachedNodeApp([MathController]);
            releaseCachedNodeApp([OtherController]);
        }
    });
});

describe('installSynchronousAnimationFrames', () => {
    test('runs the callback synchronously with timestamp 0 and restores the prior global', () => {
        const scope = globalThis as {
            requestAnimationFrame?: (callback: (timestamp: number) => void) => number;
        };
        const before = scope.requestAnimationFrame;

        const restore = installSynchronousAnimationFrames();
        const seen: number[] = [];
        const id = scope.requestAnimationFrame?.((timestamp) => seen.push(timestamp));
        expect(seen).toEqual([0]);
        expect(id).toBe(0);

        restore();
        expect(scope.requestAnimationFrame).toBe(before);
    });
});

describe('bootNodeApp properties', () => {
    it('adds builder properties to the environment before refresh', () => {
        const app = bootNodeApp([], {
            properties: {
                'notifications.webhookUrl': 'https://example.test/hook',
                nested: { value: 42 },
            },
        });

        try {
            expect(app.context.environment.getProperty('notifications.webhookUrl')).toBe('https://example.test/hook');
            expect(app.context.environment.getProperty('nested.value')).toBe(42);
        } finally {
            app.close();
        }
    });
});

describe('bootNodeApp processors', () => {
    it('runs registered processors against the entries the context creates', () => {
        class Audited {
            run(): string {
                return 'ran';
            }
        }

        const seen: string[] = [];
        const app = bootNodeApp([], {
            processors: [
                {
                    processBeforeInitialization<T>(_name: string, instance: T): T {
                        return instance;
                    },
                    processAfterInitialization<T>(name: string, instance: T): T {
                        seen.push(name);
                        return instance;
                    },
                },
            ],
        });

        try {
            app.context.setValue('audited', Audited);
            app.context.getValue('audited');

            expect(seen).toContain('audited');
        } finally {
            app.close();
        }
    });

    it('never shares a cached app between an advised and an unadvised boot', () => {
        const processor = {
            processBeforeInitialization<T>(_name: string, instance: T): T {
                return instance;
            },
            processAfterInitialization<T>(_name: string, instance: T): T {
                return instance;
            },
        };

        const plain = cachedBootNodeApp([]);
        const advised = cachedBootNodeApp([], { processors: [processor] });

        try {
            expect(advised).not.toBe(plain);
        } finally {
            advised.close();
            plain.close();
        }
    });
});
