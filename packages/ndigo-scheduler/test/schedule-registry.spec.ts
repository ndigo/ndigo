/**
 */
import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { GenericApplicationContext, type ConfigurableEnvironment } from '@ndigo/context';
import { scheduled } from '../src/scheduled';
import { ScheduleRegistry, scheduledTaskName } from '../src/schedule-registry';
import { IntervalSchedule } from '../src/schedule';
import { TaskScheduler } from '../src/task-scheduler';

const T0 = new Date('2026-09-13T10:00:00Z');

class Housekeeping {
    runs = 0;

    @scheduled('*/30 * * * * *')
    purge() {
        this.runs += 1;
    }

    @scheduled({ fixedRate: '1m' })
    beat() {
        this.runs += 1;
    }

    plain() {
        // not scheduled
    }
}

class PlainEntry {
    plain() {
        // not scheduled
    }
}

describe('@ndigo/scheduler ScheduleRegistry', () => {
    let context: GenericApplicationContext;
    let scheduler: TaskScheduler;
    let registry: ScheduleRegistry;

    beforeEach(() => {
        context = new GenericApplicationContext('test');
        scheduler = new TaskScheduler({ clock: () => T0 });
        registry = new ScheduleRegistry();
    });

    afterEach(async () => {
        await scheduler.destroy();
        registry.close();
    });

    test('discovers scheduled methods on entry instances and names them <entry>.<method>', () => {
        context.setValue('housekeeping', new Housekeeping());
        registry.scan(context, scheduler);

        expect(registry.tasks).toHaveLength(2);
        expect(scheduler.taskNames().sort()).toEqual(['housekeeping.beat', 'housekeeping.purge']);
    });

    test('inherited @scheduled methods register on the subclass', () => {
        class BaseTasks {
            @scheduled('0 0 * * *')
            nightly(): void {
                /* no-op */
            }
        }
        class SubTasks extends BaseTasks {
            @scheduled({ fixedRate: '10s' })
            heartbeat(): void {
                /* no-op */
            }
        }

        context.setValue('subTasks', new SubTasks());
        registry.scan(context, scheduler);

        expect(scheduler.taskNames().sort()).toEqual(['subTasks.heartbeat', 'subTasks.nightly']);
    });

    test('binds each run to its owner instance', async () => {
        const home = new Housekeeping();
        context.setValue('housekeeping', home);
        registry.scan(context, scheduler);

        const purge = registry.tasks.find((task) => task.name === 'housekeeping.purge');
        if (!purge) {
            throw new Error('expected a purge task');
        }

        expect(purge.schedule.kind).toBe('cron');
        await purge.run(T0);
        expect(home.runs).toBe(1);

        const beat = registry.tasks.find((task) => task.name === 'housekeeping.beat');
        if (!beat) {
            throw new Error('expected a beat task');
        }
        expect(beat.schedule.kind).toBe('fixedRate');
        expect((beat.schedule as IntervalSchedule).intervalMs).toBe(60_000);
    });

    test('a @scheduled class registered as a prototype fails init loudly', () => {
        // The application context wraps even class values in proxies, so the
        // owner-resolution guard is exercised through a raw-value context:
        // the same shape a non-proxying registry would present.
        const rawContext = {
            housekeeping: Housekeeping,
            getValue(name: string): unknown {
                return this[name as 'housekeeping'];
            },
        };

        expect(() => registry.scan(rawContext as unknown as GenericApplicationContext, scheduler)).toThrow(
            /registered as a class/
        );
        expect(scheduler.taskNames()).toEqual([]);
    });

    test('ignores non-object values and entries without schedules', () => {
        context.setValue('plain', new PlainEntry());
        context.setValue('meaningless', 'just a string');
        registry.scan(context, scheduler);

        expect(scheduler.taskNames()).toEqual([]);
    });

    test('close clears the registry and allows re-init', () => {
        context.setValue('housekeeping', new Housekeeping());
        registry.scan(context, scheduler);
        expect(registry.tasks).toHaveLength(2);

        registry.close();
        expect(registry.tasks).toHaveLength(0);

        registry.scan(context, scheduler);
        expect(registry.tasks).toHaveLength(2);
    });

    test('init refuses to run twice without close', () => {
        context.setValue('housekeeping', new Housekeeping());
        registry.scan(context, scheduler);

        expect(() => registry.scan(context, scheduler)).toThrow(/already been initialized/);
    });

    test('the task name helper matches the registered names', () => {
        context.setValue('housekeeping', new Housekeeping());
        registry.scan(context, scheduler);

        expect(scheduledTaskName('housekeeping', 'purge')).toBe('housekeeping.purge');
        expect(registry.tasks.map((task) => task.name)).toEqual([
            scheduledTaskName('housekeeping', 'purge'),
            scheduledTaskName('housekeeping', 'beat'),
        ]);
        expect(scheduler.getStats(scheduledTaskName('housekeeping', 'purge'))?.runs).toBe(0);
    });

    test('passes the tick instant to the scheduled method', async () => {
        const observed: Date[] = [];
        class InstantTasks {
            @scheduled({ fixedRate: '1m' })
            record(at: Date) {
                observed.push(at);
            }
        }

        context.setValue('instantTasks', new InstantTasks());
        registry.scan(context, scheduler);
        // The scheduler is clocked at T0; the first fire is one interval later.
        const tickAt = new Date(T0.getTime() + 61_000);
        await scheduler.tick(tickAt);

        expect(observed).toEqual([tickAt]);
    });

    test('autoStart defaults to true and can be disabled per registry', () => {
        expect(new ScheduleRegistry().isAutoStartup).toBe(true);
        expect(new ScheduleRegistry({ autoStart: false }).isAutoStartup).toBe(false);
        expect(new ScheduleRegistry({ autoStart: true }).isAutoStartup).toBe(true);
    });

    test('isAutoStartup reads scheduler.autoStart from the bound context when no option is given', () => {
        const bind = (value: unknown) => {
            const registry = new ScheduleRegistry();
            registry.setApplicationContext({
                environment: {
                    getProperty: (key: string) => (key === 'scheduler.autoStart' ? value : undefined),
                },
            } as unknown as GenericApplicationContext);
            return registry.isAutoStartup;
        };

        expect(bind(undefined)).toBe(true);
        expect(bind(true)).toBe(true);
        expect(bind(false)).toBe(false);
        expect(bind('false')).toBe(false);
        expect(bind('true')).toBe(true);
        // An explicit constructor option wins over the environment property.
        const explicit = new ScheduleRegistry({ autoStart: true });
        explicit.setApplicationContext({
            environment: { getProperty: () => false },
        } as unknown as GenericApplicationContext);
        expect(explicit.isAutoStartup).toBe(true);
    });

    test('a non-auto-start registry is not started by a refresh-driven lifecycle', async () => {
        const { MetadataConfigApplicationContext } = await import('@ndigo/context');
        const lifecycleContext = new MetadataConfigApplicationContext('no-autostart');
        lifecycleContext.setValue('housekeeping', new Housekeeping());

        class SchedulerConfiguration {
            readonly registry = new ScheduleRegistry({ autoStart: false });
        }
        const config = new SchedulerConfiguration();
        lifecycleContext.setValue('scheduleRegistry', config.registry);
        lifecycleContext.refresh();

        expect(config.registry.isRunning).toBe(false);
        expect(scheduler.taskNames()).toEqual([]);

        // Driving it manually still works.
        config.registry.scan(lifecycleContext as unknown as GenericApplicationContext, scheduler);
        expect(scheduler.taskNames()).toHaveLength(2);
        config.registry.close();
        lifecycleContext.close();
    });

    test('passes oncePerFire through to the registered task definition', () => {
        class Maintenance {
            @scheduled({ cron: '0 * * * *', lock: 'maintenance', oncePerFire: true })
            run(): void {
                /* no-op */
            }
        }

        context.setValue('maintenance', new Maintenance());
        registry.scan(context, scheduler);
        expect(registry.tasks[0]?.oncePerFire).toBe(true);
        expect(registry.tasks[0]?.lockKey).toBe('maintenance');
    });

    test('a lock resolver reads the lock name from the application context at scan time', () => {
        (context.environment as ConfigurableEnvironment).getPropertySources().addFirst('test', {
            'maintenance.lock': 'maintenance:archive',
        });

        class Maintenance {
            @scheduled({
                fixedRate: '1m',
                lock: (ctx) => String(ctx.environment.getProperty('maintenance.lock') ?? 'maintenance'),
            })
            archive(): void {
                /* no-op */
            }
        }

        context.setValue('maintenance', new Maintenance());
        registry.scan(context, scheduler);

        expect(registry.tasks[0]?.lockKey).toBe('maintenance:archive');
    });

    test('a lock resolver returning an invalid name fails loud at scan time', () => {
        class BadLock {
            @scheduled({ fixedRate: '1m', lock: () => 'not a valid name' })
            run(): void {
                /* no-op */
            }
        }

        context.setValue('badLock', new BadLock());
        expect(() => registry.scan(context, scheduler)).toThrow(/lock resolver returned an invalid lock name/);
    });

    test('a throwing lock resolver is wrapped with the task name', () => {
        class BrokenLock {
            @scheduled({
                fixedRate: '1m',
                lock: () => {
                    throw new Error('no lock configured');
                },
            })
            run(): void {
                /* no-op */
            }
        }

        context.setValue('brokenLock', new BrokenLock());
        expect(() => registry.scan(context, scheduler)).toThrow(
            /task 'brokenLock.run' lock resolver failed — no lock configured/
        );
    });
});
