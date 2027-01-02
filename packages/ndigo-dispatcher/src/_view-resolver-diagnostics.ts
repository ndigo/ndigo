/**
 * View-resolver duplicate-claim diagnostics and resolver labels.
 *
 * A view name is one flat namespace across every resolver in a chain. Resolvers
 * that expose declared `viewNames` (path-based/EJS/Island/WebComponent
 * resolvers, and single-name helpers such as `a2uiViewResolver` /
 * `toonViewResolver`) are compared up front so a collision fails at startup or
 * on the first resolution instead of silently shadowing a later resolver.
 */
import type { ViewResolver } from '@ndigo/view';
import { DuplicateViewNameError } from './error';

interface DeclaredViewNames {
    readonly names: readonly string[];
    readonly patterns: readonly RegExp[];
}

interface ResolverClaim {
    readonly resolver: ViewResolver;
    readonly index: number;
}

interface ViewNameConflict {
    readonly viewName: string;
    readonly resolvers: readonly ResolverClaim[];
}

const objectTagPattern = /^\[object (.+)\]$/u;

function objectTag(value: unknown): string | undefined {
    const match = objectTagPattern.exec(Object.prototype.toString.call(value));
    const tag = match?.[1];
    return tag === undefined || tag === 'Object' ? undefined : tag;
}

/**
 * Returns a readable label for a resolver instance (its `Symbol.toStringTag`
 * or constructor name, with its chain position).
 *
 * @param resolver - The resolver to label.
 * @param index - Zero-based position in the top-level resolver chain.
 * @returns A stable label such as `EJSViewResolver (resolver #1)`.
 */
export function viewResolverLabel(resolver: ViewResolver, index: number): string {
    const tag = objectTag(resolver);
    const constructorName =
        typeof resolver === 'object' && resolver !== null && 'constructor' in resolver
            ? (resolver.constructor as { name?: unknown } | undefined)?.name
            : undefined;
    const name =
        tag ??
        (typeof constructorName === 'string' && constructorName.length > 0 && constructorName !== 'Object'
            ? constructorName
            : 'anonymous ViewResolver');
    return `${name} (resolver #${index + 1})`;
}

function collectDeclaredViewNames(resolver: ViewResolver): DeclaredViewNames {
    const names: string[] = [];
    const patterns: RegExp[] = [];
    const seen = new Set<object>();

    const visit = (candidate: unknown): void => {
        if (typeof candidate !== 'object' || candidate === null) return;
        if (seen.has(candidate)) return;
        seen.add(candidate);
        const record = candidate as {
            readonly viewNames?: unknown;
            readonly viewResolvers?: unknown;
        };
        if (Array.isArray(record.viewNames)) {
            for (const entry of record.viewNames) {
                if (typeof entry === 'string') {
                    if (!names.includes(entry)) names.push(entry);
                } else if (entry instanceof RegExp) {
                    if (!patterns.some((pattern) => pattern.source === entry.source && pattern.flags === entry.flags)) {
                        patterns.push(entry);
                    }
                }
            }
        }
        if (Array.isArray(record.viewResolvers)) {
            for (const child of record.viewResolvers) {
                visit(child);
            }
        }
    };

    visit(resolver);
    return { names, patterns };
}

function patternMatches(pattern: RegExp, name: string): boolean {
    // Drop stateful flags so `test` never advances a shared `lastIndex`.
    const flags = pattern.flags.replace(/[gy]/gu, '');
    return new RegExp(pattern.source, flags).test(name);
}

function declaredNamesMatch(declared: DeclaredViewNames, name: string): boolean {
    return declared.names.includes(name) || declared.patterns.some((pattern) => patternMatches(pattern, name));
}

function conflictingName(left: DeclaredViewNames, right: DeclaredViewNames): string | undefined {
    for (const name of left.names) {
        if (right.names.includes(name)) return name;
        if (right.patterns.some((pattern) => patternMatches(pattern, name))) return name;
    }
    for (const name of right.names) {
        if (left.patterns.some((pattern) => patternMatches(pattern, name))) return name;
    }
    for (const leftPattern of left.patterns) {
        for (const rightPattern of right.patterns) {
            if (leftPattern.source === rightPattern.source && leftPattern.flags === rightPattern.flags) {
                return `/${leftPattern.source}/${leftPattern.flags}`;
            }
        }
    }
    return undefined;
}

function findConflicts(resolvers: readonly ViewResolver[]): ViewNameConflict[] {
    const declared = resolvers.map((resolver) => collectDeclaredViewNames(resolver));
    const conflicts: ViewNameConflict[] = [];
    for (let leftIndex = 0; leftIndex < resolvers.length; leftIndex++) {
        const left = declared[leftIndex];
        if (left === undefined || (left.names.length === 0 && left.patterns.length === 0)) continue;
        for (let rightIndex = leftIndex + 1; rightIndex < resolvers.length; rightIndex++) {
            const right = declared[rightIndex];
            if (right === undefined || (right.names.length === 0 && right.patterns.length === 0)) continue;
            const viewName = conflictingName(left, right);
            if (viewName === undefined) continue;
            conflicts.push({
                viewName,
                resolvers: [
                    { resolver: resolvers[leftIndex] as ViewResolver, index: leftIndex },
                    { resolver: resolvers[rightIndex] as ViewResolver, index: rightIndex },
                ],
            });
        }
    }
    return conflicts;
}

/**
 * Throws when two top-level resolvers statically claim the same view name.
 *
 * @param resolvers - The resolved view-resolver chain.
 * @throws DuplicateViewNameError naming the duplicate view and both resolvers.
 */
export function assertNoDuplicateViewNames(resolvers: readonly ViewResolver[]): void {
    if (resolvers.length < 2) return;
    const conflict = findConflicts(resolvers)[0];
    if (conflict === undefined) return;
    throw new DuplicateViewNameError(
        conflict.viewName,
        conflict.resolvers.map((claim) => viewResolverLabel(claim.resolver, claim.index))
    );
}

/**
 * Throws when more than one top-level resolver statically claims `viewName`.
 *
 * @param resolvers - The resolved view-resolver chain.
 * @param viewName - The requested view name.
 * @throws DuplicateViewNameError naming the duplicate view and both resolvers.
 */
export function assertUniqueViewName(resolvers: readonly ViewResolver[], viewName: string): void {
    if (resolvers.length < 2) return;
    const claimants: ResolverClaim[] = [];
    for (let index = 0; index < resolvers.length; index++) {
        const resolver = resolvers[index];
        if (resolver === undefined) continue;
        if (declaredNamesMatch(collectDeclaredViewNames(resolver), viewName)) {
            claimants.push({ resolver, index });
        }
    }
    if (claimants.length < 2) return;
    throw new DuplicateViewNameError(
        viewName,
        claimants.map((claim) => viewResolverLabel(claim.resolver, claim.index))
    );
}
