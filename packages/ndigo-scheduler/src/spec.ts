/**
 * Schedule specification: duration and cron parsing.
 */
import type { ApplicationContext } from '@ndigo/context';

/**
 * Resolves a distributed-lock name at registration time from the application
 * context (e.g. reading `maintenance.lock` from the environment).
 *
 * @param context - The application context the registry scans.
 * @returns The lock name (`[A-Za-z0-9._:-]` characters).
 *
 * @example
 * ```ts
 * const lock: LockNameResolver = (context) => String(context.environment.getProperty('maintenance.lock') ?? 'maintenance');
 * ```
 */
export type LockNameResolver = (context: ApplicationContext) => string;

/**
 * A duration: milliseconds, or a compact unit string (`'10s'`, `'5m'`,
 * `'2h'`, `'1d'`).
 *
 * @example
 * ```ts
 * const duration: DurationValue = '5m';
 * ```
 */
export type DurationValue = number | string;

const UNIT_MILLIS = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 } as const;

const durationPattern = /^(\d+(?:\.\d+)?)(s|m|h|d)$/iu;

/**
 * Parses a {@link DurationValue} into milliseconds.
 *
 * @param value - Milliseconds (number) or a compact unit string.
 * @param label - Field name used in error messages.
 * @param options - When `positive` is set, zero is rejected (used for
 *   intervals, where a zero period can never fire).
 * @returns The duration in milliseconds.
 * @throws When the value is not a finite non-negative number of
 *   milliseconds or a `'10s'`-style string.
 *
 * @example
 * ```ts
 * parseDuration('5m'); // 300000
 * ```
 */
export function parseDuration(value: DurationValue, label = 'duration', options: { positive?: boolean } = {}): number {
    if (typeof value === 'number') {
        if (Number.isFinite(value) && value >= 0 && (!options.positive || value > 0)) {
            return value;
        }
        throw new TypeError(
            options.positive && value <= 0
                ? `${label}: expected a positive millisecond value, got ${String(value)}`
                : `${label}: expected a finite non-negative millisecond value, got ${String(value)}`
        );
    }

    const match = durationPattern.exec(value);
    if (!match) {
        throw new TypeError(`${label}: invalid duration '${value}' — use milliseconds or '10s', '5m', '2h', '1d'`);
    }

    const milliseconds = Math.round(Number(match[1]) * UNIT_MILLIS[match[2].toLowerCase() as keyof typeof UNIT_MILLIS]);
    if (options.positive && milliseconds <= 0) {
        throw new TypeError(`${label}: expected a positive duration, got '${value}'`);
    }
    return milliseconds;
}

/**
 * A cron trigger with optional time zone and run-time cap.
 *
 * @example
 * ```ts
 * const spec: CronScheduleSpec = { cron: '0 0 * * *' };
 * ```
 */
export interface CronScheduleSpec {
    /**
     * Cron expression (croner syntax — 5, 6, or 7 fields auto-detected).
     */
    cron: string;
    /**
     * IANA time-zone identifier the schedule is evaluated in.
     */
    timeZone?: string;
    /**
     * Caps a run: the single-flight lock is released and a warning logged
     * when a run exceeds this duration (the task itself is not cancelled).
     */
    maxRunTime?: DurationValue;
    /**
     * Distributed lock key: the runner acquires the named lock
     * before each run and releases it after (finally-style), so only one
     * node executes this schedule at a time. Requires a `lockDriver` entry
     * (in-process or `@ndigo/redis/locks`). A function resolves the name at
     * registration time from the application context (see
     * {@link LockNameResolver}).
     */
    lock?: string | LockNameResolver;
    /**
     * How long the runner waits for a contended lock before skipping the
     * fire. Omitted (default): skip immediately on contention.
     */
    lockWait?: DurationValue;
    /**
     * Poll interval while waiting for a contended lock (default 100 ms).
     */
    lockWaitStep?: DurationValue;
    /**
     * Lease duration for the acquired lock (default 60 s). Must cover the
     * whole run — a lease that lapses mid-run lets another node take over
     * (at-least-once posture, like the job driver).
     */
    lockTTL?: DurationValue;
    /**
     * Retain a per-fire claim so the same wall-clock fire runs on at most one
     * node: the lock key becomes `<lock>:fire:<fireInstantMs>` and is **not**
     * released after the run (the lease expires by `lockTTL`). Requires
     * `lock`. Use cron (identical fire instants across nodes) rather than
     * `fixedRate`/`fixedDelay`, whose anchors are process-local. Default
     * `false` (the lock is released in the run `finally`).
     */
    oncePerFire?: boolean;
}

/**
 * An interval trigger — `fixedRate` (period measured from run start) or
 * `fixedDelay` (period measured from run end). Exactly one is required.
 *
 * @example
 * ```ts
 * const spec: IntervalScheduleSpec = { fixedRate: '5m' };
 * ```
 */
export interface IntervalScheduleSpec {
    /**
     * Run every N milliseconds, starting the interval when a run starts.
     */
    fixedRate?: DurationValue;
    /**
     * Run every N milliseconds, starting the interval when a run finishes.
     */
    fixedDelay?: DurationValue;
    /**
     * Caps a run: the single-flight lock is released and a warning logged
     * when a run exceeds this duration (the task itself is not cancelled).
     */
    maxRunTime?: DurationValue;
    /**
     * Distributed lock key (or a function resolving it at registration time)
     * — see the cron spec's `lock` for the contract; the two spec forms share
     * the same lock option set.
     */
    lock?: string | LockNameResolver;
    /** How long to wait for a contended lock before skipping (see cron spec). */
    lockWait?: DurationValue;
    /** Poll interval while waiting for a contended lock (default 100 ms). */
    lockWaitStep?: DurationValue;
    /** Lease duration for the acquired lock (default 60 s). */
    lockTTL?: DurationValue;
    /** Retain a per-fire claim so the same wall-clock fire runs at most once (see cron spec). */
    oncePerFire?: boolean;
}

/**
 * What `@scheduled` accepts: a bare cron string, a cron spec, or an
 * interval spec.
 *
 * @example
 * ```ts
 * const spec: ScheduledSpec = { cron: '0 0 * * *' };
 * ```
 */
export type ScheduledSpec = string | CronScheduleSpec | IntervalScheduleSpec;

/**
 * The normalized, validated schedule record written into `Symbol.metadata`
 * by `@scheduled`.
 *
 * @example
 * ```ts
 * const spec: NormalizedScheduledSpec = { cron: '0 0 * * *' };
 * ```
 */
export interface NormalizedScheduledSpec {
    /** Standard five-field cron expression, when the spec declared `cron`. */
    readonly cron?: string;
    /** Fixed-rate interval in milliseconds, when the spec declared `fixedRate`. */
    readonly fixedRateMs?: number;
    /** Fixed-delay interval in milliseconds, when the spec declared `fixedDelay`. */
    readonly fixedDelayMs?: number;
    /** IANA time zone the cron expression is evaluated in. */
    readonly timeZone?: string;
    /** Per-run execution budget in milliseconds; `undefined` = unbounded. */
    readonly maxRunTimeMs?: number;
    /** Distributed lock key, when the spec declared a literal `lock`. */
    readonly lockKey?: string;
    /**
     * Resolves the distributed lock key from the application context when the
     * spec declared `lock` as a function; `ScheduleRegistry` resolves it at
     * registration time and validates the result like a literal.
     */
    readonly lockKeyResolver?: LockNameResolver;
    /** Contended-lock wait budget in milliseconds (`0` = skip immediately). */
    readonly lockWaitMs?: number;
    /** Contended-lock poll interval in milliseconds. */
    readonly lockWaitStepMs?: number;
    /** Lock lease duration in milliseconds. */
    readonly lockTTLMs?: number;
    /**
     * When `true`, the lock is retained per fire under
     * `<lockKey>:fire:<fireInstantMs>` until its TTL expires instead of being
     * released after the run.
     */
    readonly oncePerFire?: boolean;
}
