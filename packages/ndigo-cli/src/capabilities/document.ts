/**
 * The JSON documents `ndigo add` and the `plan_capability` / `apply_capability`
 * MCP tools return. One shaping module, so the CLI and the MCP server return
 * the same document for the same plan and cannot drift.
 */
import type { CapabilityApplyError, CapabilityApplyResult, CapabilityExecution } from './apply.js';

/** The machine-readable plan document. */
export interface CapabilityPlanDocument {
    /** The capability id. */
    readonly capability: string;
    /** Whether the run was a plan or an apply. */
    readonly mode: 'plan' | 'apply';
    /** Every declared operation with its classification. */
    readonly steps: readonly unknown[];
    /** Blocking conflicts; a plan with conflicts still exits `0`. */
    readonly conflicts: readonly string[];
    /** Files the plan would write (pending steps only). */
    readonly writes: readonly unknown[];
    /** Packages the plan would install. */
    readonly dependencies: readonly string[];
    /** Resolved template variables. */
    readonly variables: Readonly<Record<string, string>>;
}

/** The machine-readable apply result appended to a plan document. */
export interface CapabilityApplyDocument {
    /** Whether anything was written, edited, or installed. */
    readonly applied: boolean;
    /** Files written. */
    readonly written: readonly string[];
    /** JSON pointers updated, as `path#pointer`. */
    readonly edited: readonly string[];
    /** Packages installed. */
    readonly installed: readonly string[];
    /** Packages skipped because `--skipInstall` was passed. */
    readonly skipped: readonly string[];
}

/**
 * Shapes the plan half of the document.
 *
 * @param execution - The plan and its rendered payloads.
 * @returns The plan document.
 *
 * @example
 * ```ts
 * const document = planDocument(execution);
 * console.log(document.mode); // 'plan'
 * ```
 */
export function planDocument(execution: CapabilityExecution): CapabilityPlanDocument {
    const { plan } = execution;
    return {
        capability: plan.capability,
        mode: plan.mode,
        steps: plan.steps,
        conflicts: plan.conflicts,
        writes: plan.writes,
        dependencies: plan.dependencies,
        variables: plan.variables,
    };
}

/**
 * Shapes the apply half of the document.
 *
 * @param result - What was written, edited, and installed.
 * @returns The apply document.
 *
 * @example
 * ```ts
 * const document = applyDocument(result);
 * console.log(document.applied); // true
 * ```
 */
export function applyDocument(result: CapabilityApplyResult): CapabilityApplyDocument {
    return {
        applied: result.written.length + result.edited.length + result.installed.length > 0,
        written: result.written,
        edited: result.edited,
        installed: result.installed,
        skipped: result.skipped,
    };
}

/**
 * Shapes the failure document: the plan plus `applied: false`, the error, and
 * — when the failure was rolled back — the step that failed.
 *
 * @param execution - The plan the failed apply was built from.
 * @param message - The failure message.
 * @param rollback - Present when the failure rolled the application back.
 * @returns The failure document.
 *
 * @example
 * ```ts
 * const document = failedApplyDocument(execution, 'npm install failed', { step: 'install' });
 * console.log(document.rolledBack); // true
 * ```
 */
export function failedApplyDocument(
    execution: CapabilityExecution,
    message: string,
    rollback?: { step: CapabilityApplyError['step'] }
): CapabilityPlanDocument & {
    applied: false;
    error: string;
    rolledBack?: true;
    failedStep?: CapabilityApplyError['step'];
} {
    return {
        ...planDocument(execution),
        applied: false,
        error: message,
        ...(rollback === undefined ? {} : { rolledBack: true as const, failedStep: rollback.step }),
    };
}
