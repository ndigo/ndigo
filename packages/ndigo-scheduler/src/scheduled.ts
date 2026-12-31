/**
 * `@scheduled` — declarative, Node-only task scheduling.
 */
import '@tsmetadata/polyfill';
import { Cron } from 'croner';
import { assertDecoratorTarget, FrameworkError, methodAnnotation } from '@ndigo/core';
import { getErrorMessage } from '@ndigo/util';
import { isValidTimeZone } from './time-zones';
import { NormalizedScheduledSpec, ScheduledSpec, parseDuration, type LockNameResolver } from './spec';

/**
 * Metadata key under which `@scheduled` writes its per-method spec
 * (`schedule:scheduled:<methodName>`).
 */
export const SCHEDULED_METADATA_KEY = 'schedule:scheduled';

/** The `schedule:scheduled` handle: the decorator writes it, the registry reads it. */
export const scheduledSpec = methodAnnotation<NormalizedScheduledSpec>(SCHEDULED_METADATA_KEY, { advised: false });

/**
 * Parses a duration field that arrived as `unknown` (from object spread
 * narrowing), after validating it is a {@link DurationValue}.
 *
 * @param value - The raw field value.
 * @param label - Field name used in error messages.
 * @param options - Forwarded to {@link parseDuration} (positive intervals).
 * @returns The duration in milliseconds.
 */
function parseDurationValue(value: unknown, label: string, options?: { positive?: boolean }): number {
    if (typeof value !== 'number' && typeof value !== 'string') {
        throw new TypeError(`${label}: expected milliseconds or a '10s'-style string, got ${typeof value}`);
    }
    return parseDuration(value, label, options);
}

/**
 * Distributed lock names: identifier characters matching the Redis-key and
 * in-process namespaces (mirrors the lock drivers' own key rule).
 */
const lockNamePattern = /^[A-Za-z0-9._:-]+$/;

/**
 * Validates a distributed lock name (literal or resolver result).
 *
 * @param lock - The candidate name.
 * @param where - Call-site label for the error message.
 * @returns The validated name.
 * @throws `TypeError` when the name is not a string of `[A-Za-z0-9._:-]` characters.
 *
 * @example
 * assertLockName('maintenance:archive'); // 'maintenance:archive'
 */
export function assertLockName(lock: unknown, where = '@scheduled'): string {
    if (typeof lock !== 'string' || !lockNamePattern.test(lock)) {
        throw new TypeError(`${where}: invalid lock name ${JSON.stringify(lock)} — use [A-Za-z0-9._:-] characters`);
    }
    return lock;
}

/**
 * Normalizes and validates the lock options shared by both spec
 * forms: `lock`, `lockWait`, `lockWaitStep`, `lockTTL`.
 *
 * @param spec - The raw spec object (unknown-typed via narrowing).
 * @returns The normalized lock fields; absent when `lock` is absent.
 * @throws On a malformed lock name or duration.
 */
function resolveLockFields(spec: {
    lock?: unknown;
    lockWait?: unknown;
    lockWaitStep?: unknown;
    lockTTL?: unknown;
    oncePerFire?: unknown;
}): {
    lockKey?: string;
    lockKeyResolver?: LockNameResolver;
    lockWaitMs?: number;
    lockWaitStepMs?: number;
    lockTTLMs?: number;
    oncePerFire?: boolean;
} {
    const { lock, lockWait, lockWaitStep, lockTTL, oncePerFire } = spec;
    if (oncePerFire !== undefined && typeof oncePerFire !== 'boolean') {
        throw new TypeError(`@scheduled: oncePerFire must be a boolean, got ${typeof oncePerFire}`);
    }
    if (oncePerFire === true && lock === undefined) {
        throw new TypeError('@scheduled: oncePerFire requires a lock — declare lock (string or resolver) alongside it');
    }
    if (lock === undefined) {
        return {};
    }
    if (typeof lock !== 'string' && typeof lock !== 'function') {
        throw new TypeError(
            `@scheduled: invalid lock name ${JSON.stringify(lock)} — use [A-Za-z0-9._:-] characters or a (context) => string resolver`
        );
    }
    // A literal is validated now; a resolver's result is validated when the
    // registry resolves it against the application context.
    const lockField =
        typeof lock === 'function' ? { lockKeyResolver: lock as LockNameResolver } : { lockKey: assertLockName(lock) };
    return {
        ...lockField,
        ...(lockWait !== undefined ? { lockWaitMs: parseDurationValue(lockWait, 'lockWait') } : {}),
        ...(lockWaitStep !== undefined
            ? { lockWaitStepMs: parseDurationValue(lockWaitStep, 'lockWaitStep', { positive: true }) }
            : {}),
        ...(lockTTL !== undefined ? { lockTTLMs: parseDurationValue(lockTTL, 'lockTTL', { positive: true }) } : {}),
        ...(oncePerFire === true ? { oncePerFire: true } : {}),
    };
}

/**
 * Normalizes and validates a {@link ScheduledSpec} into its canonical form.
 *
 * Throws at decoration time for malformed cron expressions, durations, and
 * time zones — in any environment importing the module, the browser
 * included.
 *
 * @param spec - The supplied schedule.
 * @returns The normalized schedule record.
 *
 * @example
 * ```ts
 * const spec = resolveScheduledSpec({ cron: '0 0 * * *' });
 * ```
 */
export function resolveScheduledSpec(spec: ScheduledSpec): NormalizedScheduledSpec {
    if (typeof spec === 'string') {
        return resolveScheduledSpec({ cron: spec });
    }
    if (spec === null || typeof spec !== 'object') {
        throw new TypeError(`@scheduled: expected a cron string or spec object, got ${typeof spec}`);
    }

    if ('cron' in spec && typeof spec.cron === 'string') {
        const timeZone = 'timeZone' in spec && typeof spec.timeZone === 'string' ? spec.timeZone : undefined;
        const maxRunTime = 'maxRunTime' in spec ? spec.maxRunTime : undefined;

        validateCron(spec.cron);
        if (timeZone !== undefined && !isValidTimeZone(timeZone)) {
            throw new TypeError(
                `@scheduled: invalid time zone '${timeZone}' — use an IANA identifier (see TimeZones) and check for typos`
            );
        }
        return {
            cron: spec.cron,
            ...(timeZone !== undefined ? { timeZone } : {}),
            ...(maxRunTime !== undefined ? { maxRunTimeMs: parseDurationValue(maxRunTime, 'maxRunTime') } : {}),
            ...resolveLockFields(spec),
        };
    }

    const fixedRate = 'fixedRate' in spec ? spec.fixedRate : undefined;
    const fixedDelay = 'fixedDelay' in spec ? spec.fixedDelay : undefined;
    const maxRunTime = 'maxRunTime' in spec ? spec.maxRunTime : undefined;

    if (fixedRate === undefined && fixedDelay === undefined) {
        throw new TypeError(
            '@scheduled: unknown spec — expected a cron string, { cron } or { fixedRate | fixedDelay }'
        );
    }
    if (fixedRate !== undefined && fixedDelay !== undefined) {
        throw new TypeError('@scheduled: interval specs need exactly one of fixedRate or fixedDelay');
    }

    return {
        ...(fixedRate !== undefined
            ? { fixedRateMs: parseDurationValue(fixedRate, 'fixedRate', { positive: true }) }
            : {}),
        ...(fixedDelay !== undefined
            ? { fixedDelayMs: parseDurationValue(fixedDelay, 'fixedDelay', { positive: true }) }
            : {}),
        ...(maxRunTime !== undefined ? { maxRunTimeMs: parseDurationValue(maxRunTime, 'maxRunTime') } : {}),
        ...resolveLockFields(spec),
    };
}

/**
 * Throws when the cron expression does not parse.
 *
 * @param expression - The cron expression to validate.
 */
function validateCron(expression: string): void {
    try {
        new Cron(expression);
    } catch (error) {
        throw new TypeError(`@scheduled: invalid cron expression '${expression}' — ${getErrorMessage(error)}`, {
            cause: error,
        });
    }
}

/**
 * Marks a method as a scheduled task.
 *
 * The decorated method receives the tick instant (`Date`) as its first
 * argument: the `now` passed to `TaskScheduler.tick(now)`, or the due time the
 * timer fired for. Tests can therefore drive a task deterministically by
 * calling `scheduler.tick(fixedDate)` instead of waiting on the wall clock.
 *
 * The task registers under the name `<entryName>.<methodName>` (see
 * `scheduledTaskName` in `ScheduleRegistry`).
 *
 * Node-only: the decorator refuses to apply in environments without a
 * `process` global (genuine browsers). Bundlers that polyfill `process` can
 * evade the runtime check — the `no-scheduled-in-browser` lint rule covers
 * repository code and docs cover the rest.
 *
 * @param spec - A cron string, `{ cron }`, or `{ fixedRate | fixedDelay }`
 *   specification (with optional `timeZone` and `maxRunTime`).
 * @returns The class method decorator.
 *
 * @example
 * ```ts
 * class Reports {
 *     @scheduled('0 0 * * *')
 *     async nightly(at: Date) {
 *         // `at` is the tick instant
 *     }
 * }
 * ```
 */
export function scheduled(spec: ScheduledSpec) {
    const normalized = resolveScheduledSpec(spec);

    if (typeof process === 'undefined') {
        throw new FrameworkError(
            '@scheduled is a Node-only decorator — scheduled tasks cannot run in the browser. Move the task to a server-side class.'
        );
    }

    return function (value: Function, context: ClassMethodDecoratorContext): void {
        assertDecoratorTarget(context, ['method'], 'scheduled');
        void value;
        scheduledSpec(normalized)(value, context);
    };
}

/**
 * Reads the schedule recorded by `@scheduled` for a method.
 *
 * @param target - The decorated class constructor.
 * @param methodName - The decorated method name.
 * @returns The normalized schedule, or `undefined` when not scheduled.
 *
 * @example
 * ```ts
 * const spec = getScheduledSpec(AppService, 'nightly');
 * ```
 */
export function getScheduledSpec(target: object, methodName: string): NormalizedScheduledSpec | undefined {
    return scheduledSpec.of(target, methodName);
}
