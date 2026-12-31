/**
 * Type-safe entry handles for the ndigo-scheduler contracts.
 */
import { ContextToken } from '@ndigo/factory';
import type { TaskScheduler } from './task-scheduler';
import type { ScheduleRegistry } from './schedule-registry';

/**
 * Token for the node platform's {@link TaskScheduler} entry. The node
 * auto-configuration registers the `taskScheduler()` entry;
 * consumers resolve it with `context.getValue(TASK_SCHEDULER)`.
 */
export const TASK_SCHEDULER = new ContextToken<TaskScheduler>('taskScheduler');

/**
 * Token for the node platform's {@link ScheduleRegistry} entry. The node
 * auto-configuration registers the `scheduleRegistry()` entry; with
 * `scheduler.autoStart: false` resolve it through the token and call
 * `scan(context, scheduler)` yourself (the scheduler resolves via
 * {@link TASK_SCHEDULER}).
 */
export const SCHEDULE_REGISTRY = new ContextToken<ScheduleRegistry>('scheduleRegistry');
