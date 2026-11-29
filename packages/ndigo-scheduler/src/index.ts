/**
 * Task scheduling with cron, interval, and fixed-delay triggers.
 *
 * Provides `TaskScheduler` and the `@scheduled` decorator for declaring
 * recurring tasks.
 *
 * @example
 * ```ts
 * import { IntervalSchedule, TaskScheduler } from '@ndigo/scheduler';
 *
 * const scheduler = new TaskScheduler({ clock: () => new Date('2026-01-01T00:00:00.000Z') });
 * let runs = 0;
 * scheduler.register({
 *     name: 'heartbeat',
 *     schedule: new IntervalSchedule('fixedRate', 60_000),
 *     run: () => {
 *         runs += 1;
 *     },
 * });
 *
 * console.log(scheduler.taskNames()); // ['heartbeat']
 * console.log(await scheduler.tick(new Date('2026-01-01T00:01:00.000Z'))); // 1
 * console.log(runs); // 1
 * ```
 */
export * from './context-tokens';
export * from './spec';
export * from './time-zones';
export * from './scheduled';
export * from './schedule';
export * from './task-scheduler';
export * from './schedule-registry';
