/**
 * Application-context logging: logger handles and environment-driven settings.
 *
 * This layer owns the context-facing logging surface. `LoggerFactory` is
 * process-global, so only a root context applies environment logging config;
 * see `_applyLoggingConfig()` for the ownership rule.
 */
import { getErrorMessage } from '@ndigo/util';
import { getLogger, type Logger, LoggerFactory, levelToSeverityNumber } from '@ndigo/log';
import { AbstractContextEnvironment } from './_context-environment';

/**
 * Base context layer that manages logger handles and logging configuration.
 */
export abstract class AbstractContextLogging extends AbstractContextEnvironment {
    /**
     * Returns a logger backed by the shared `LoggerFactory`. When `name` is
     * omitted the context's own name is used.
     *
     * The returned logger is context-aware: when a span is active its
     * records carry the span's `traceId`/`spanId`, so a module-level
     * `getLogger(...)` and a context-injected logger correlate to the same
     * trace tree.
     *
     * @param name - Optional logger name. Defaults to the context name.
     * @returns A `Logger` handle following the factory's current settings.
     */
    getLogger(name?: string): Logger {
        return getLogger(name || this.name);
    }

    /**
     * Applies logging settings from the environment, if present.
     *
     * Reads optional `logging.type` ('console' | 'open-telemetry' | 'none'),
     * `logging.threshold` (a level name, e.g. 'debug'/'info'/'warn'/'error'),
     * and `logging.contextAware` (boolean) from the environment and forwards
     * them to `LoggerFactory`. Absent keys leave the current (default)
     * settings untouched, so module-level `getLogger(...)` and context-injected
     * loggers keep their defaults when no logging config is supplied.
     *
     * Ownership: `LoggerFactory` is process-global, so only a ROOT
     * context (no parent) configures it — a child or feature context that
     * refreshes later must not reconfigure logging for unrelated contexts.
     * Two independent root contexts in one process are outside this guard:
     * the later refresh wins, which is why boot wiring (a single root)
     * remains the recommended place for logging configuration.
     */
    protected _applyLoggingConfig(): void {
        if (this.parent !== null) {
            return;
        }
        try {
            const type = this.environment.getProperty('logging.type');
            const threshold = this.environment.getProperty('logging.threshold');
            const contextAware = this.environment.getProperty('logging.contextAware');

            const settings: {
                type?: 'console' | 'open-telemetry' | 'none';
                threshold?: ReturnType<typeof levelToSeverityNumber>;
                contextAware?: boolean;
            } = {};
            if (typeof type === 'string' && (type === 'console' || type === 'open-telemetry' || type === 'none')) {
                settings.type = type;
            }
            if (typeof threshold === 'string') {
                settings.threshold = levelToSeverityNumber(threshold);
            }
            if (typeof contextAware === 'boolean') {
                settings.contextAware = contextAware;
            }
            if (Object.keys(settings).length > 0) {
                LoggerFactory.configure(settings as Parameters<typeof LoggerFactory.configure>[0]);
            }
        } catch (error) {
            // Logging config is optional; never fail refresh because of it —
            // but report the ignored value instead of swallowing silently.
            this.getLogger('ndigo-context').warn(`Ignoring invalid logging configuration: ${getErrorMessage(error)}`);
        }
    }
}
