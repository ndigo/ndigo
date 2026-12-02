/**
 * Reference-integrity checks for the capability catalog: ids, packages,
 * guides, skills, templates, checks, and the manifest/catalog back-reference.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { usageError } from '../helpers/app-scripts.js';
import {
    CAPABILITIES_DIR,
    loadCatalog,
    loadCheckIds,
    loadCheckTargets,
    loadGuideSlugs,
    loadPackageFacts,
    loadSkillIds,
} from './catalog.js';
import type { CapabilityEntry, CatalogLoad, PackageFact } from './catalog.js';

/** Everything a catalog entry may reference, resolved once per check pass.
 *
 * @example
 * ```ts
 * const value = {} as CatalogReferences;
 * ```
 */
export interface CatalogReferences {
    /** Guide slugs listed in the shipped docs index. */
    readonly guides: ReadonlySet<string>;
    /** Skill ids shipped with the CLI. */
    readonly skills: ReadonlySet<string>;
    /** Package facts declared by the `ndigo` manifest blocks. */
    readonly packages: ReadonlyMap<string, PackageFact>;
    /** Check ids in the declared check vocabulary. */
    readonly checks: ReadonlySet<string>;
    /** Per-check target vocabulary (`mcp-stdio` → `tools/list`); absent when the check defines none. */
    readonly checkTargets: ReadonlyMap<string, ReadonlySet<string>>;
}

/** The resolved reference sets plus any read errors from the generated indexes.
 *
 * @example
 * ```ts
 * const value = {} as CatalogReferenceLoad;
 * ```
 */
export interface CatalogReferenceLoad {
    /** The sets a catalog validates against. */
    readonly references: CatalogReferences;
    /** Problems reading the generated `packages.json`, empty when current. */
    readonly errors: readonly string[];
}

/**
 * Resolves the reference sets the catalog validates against.
 *
 * @returns The guides, skills, package facts, and checks shipped with the CLI.
 *
 * @example
 * ```ts
 * loadCatalogReferences();
 * ```
 */
export function loadCatalogReferences(): CatalogReferenceLoad {
    const errors: string[] = [];
    const packages = loadPackageFacts(errors);
    return {
        references: {
            guides: new Set(loadGuideSlugs()),
            skills: new Set(loadSkillIds()),
            packages: new Map(packages.map((fact) => [fact.name, fact])),
            checks: new Set(loadCheckIds()),
            checkTargets: loadCheckTargets(),
        },
        errors,
    };
}

/**
 * Validates a loaded catalog against the shipped reference sets.
 *
 * @param catalog - The loaded capabilities and items.
 * @param references - The reference sets to resolve against.
 * @returns Human-readable problems; empty when the catalog is consistent.
 *
 * @example
 * ```ts
 * validateCatalog();
 * ```
 */
export function validateCatalog(catalog: CatalogLoad, references: CatalogReferences): string[] {
    const problems = [...catalog.errors];
    const seen = new Map<string, string>();

    for (const capability of catalog.capabilities) {
        const previous = seen.get(capability.id);
        if (previous !== undefined) problems.push(`duplicate id "${capability.id}" (${previous} and capability)`);
        seen.set(capability.id, 'capability');

        if (!references.guides.has(capability.guide)) {
            problems.push(`capability "${capability.id}" names unknown guide "${capability.guide}"`);
        }
        if (capability.skill !== undefined && !references.skills.has(capability.skill)) {
            problems.push(`capability "${capability.id}" names unknown skill "${capability.skill}"`);
        }
        for (const check of capability.checks) {
            const separator = check.indexOf(':');
            const id = separator === -1 ? check : check.slice(0, separator);
            if (!references.checks.has(id)) {
                problems.push(`capability "${capability.id}" names unknown check "${check}"`);
                continue;
            }
            const target = separator === -1 ? undefined : check.slice(separator + 1);
            const allowed = references.checkTargets.get(id);
            if (target !== undefined && allowed !== undefined && !allowed.has(target)) {
                problems.push(
                    `capability "${capability.id}" check "${check}" has an unsupported target — known targets: ${[...allowed].join(', ')}`
                );
            }
        }
        for (const package_ of capability.packages) {
            const fact = references.packages.get(package_);
            if (fact === undefined) {
                problems.push(`capability "${capability.id}" names unknown package "${package_}"`);
            } else if (!fact.capabilities.includes(capability.id)) {
                problems.push(
                    `capability "${capability.id}" names ${package_}, but its manifest does not declare the capability`
                );
            }
        }
        validateOps(capability, problems);
    }

    for (const item of catalog.items) {
        const previous = seen.get(item.id);
        if (previous !== undefined) problems.push(`duplicate id "${item.id}" (${previous} and item)`);
        seen.set(item.id, 'item');
    }

    for (const fact of references.packages.values()) {
        for (const id of fact.capabilities) {
            const capability = catalog.capabilities.find((candidate) => candidate.id === id);
            if (capability === undefined) {
                problems.push(`package ${fact.name} declares unknown capability "${id}"`);
            } else if (!capability.packages.includes(fact.name)) {
                problems.push(`package ${fact.name} declares "${id}", but the capability does not name the package`);
            }
        }
    }
    return problems;
}

function validateOps(capability: CapabilityEntry, problems: string[]): void {
    const writes = new Set<string>();
    const edits = new Set<string>();
    const usedVariables = new Set<string>();
    for (const op of capability.ops) {
        if (op.op === 'addDependency') {
            for (const package_ of op.packages) {
                if (!isPackageName(package_))
                    problems.push(`capability "${capability.id}" adds invalid package "${package_}"`);
            }
        } else if (op.op === 'writeFile') {
            if (writes.has(op.path)) problems.push(`capability "${capability.id}" writes "${op.path}" twice`);
            writes.add(op.path);
            if (!isSafeRelativePath(op.path)) {
                problems.push(`capability "${capability.id}" writes outside the app: "${op.path}"`);
            }
            if (!isSafeRelativePath(op.template)) {
                problems.push(`capability "${capability.id}" has an invalid template path "${op.template}"`);
            } else {
                const template = join(CAPABILITIES_DIR, capability.id, op.template);
                if (!existsSync(template)) {
                    problems.push(`capability "${capability.id}" is missing template "${op.template}"`);
                } else {
                    const result = templateVariableProblems(capability, template, op.template);
                    problems.push(...result.problems);
                    for (const name of result.used) usedVariables.add(name);
                }
            }
        } else {
            const target = `${op.path}#${op.pointer}`;
            if (edits.has(target)) problems.push(`capability "${capability.id}" edits "${target}" twice`);
            edits.add(target);
            if (!isSafeRelativePath(op.path)) {
                problems.push(`capability "${capability.id}" edits outside the app: "${op.path}"`);
            }
            if (!op.pointer.startsWith('/')) {
                problems.push(`capability "${capability.id}" has an invalid JSON pointer "${op.pointer}"`);
            }
        }
    }
    for (const variable of capability.variables ?? []) {
        if (!usedVariables.has(variable.name)) {
            problems.push(`capability "${capability.id}" declares unused variable "${variable.name}"`);
        }
    }
}

/**
 * Loads the catalog and fails when any entry or reference is invalid.
 *
 * @internal Package-internal: `ndigo add` and `ndigo verify` are the public
 * entry points; this helper is not re-exported from the package root.
 *
 * @returns The valid capabilities.
 * @throws A usage error listing every catalog problem.
 */
export function loadValidatedCapabilities(): readonly CapabilityEntry[] {
    const catalog = loadCatalog();
    const loaded = loadCatalogReferences();
    const errors = [...loaded.errors, ...validateCatalog(catalog, loaded.references)];
    if (errors.length > 0) throw usageError(`capability catalog is invalid:\n  ${errors.join('\n  ')}`);
    return catalog.capabilities;
}

/**
 * Rejects absolute, traversal, and backslash paths.
 *
 * @example
 * ```ts
 * isSafeRelativePath('src/mcp.ts'); // true
 * ```
 *
 * @param path - Application-relative path from the catalog.
 * @returns Whether the path stays inside the application.
 */
export function isSafeRelativePath(path: string): boolean {
    if (path === '' || path.startsWith('/') || path.includes('\\')) return false;
    return path.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

function isPackageName(value: string): boolean {
    return /^@ndigo\/[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u.test(value);
}

/**
 * Checks a template's placeholders against declared variables. `appName` is
 * built in; every other placeholder must be declared, and every declaration
 * must be used.
 *
 * @param capability - The catalog entry.
 * @param file - Absolute template path.
 * @param template - Catalog-relative template path, for messages.
 * @returns Problems and the placeholders this template uses.
 */
function templateVariableProblems(
    capability: CapabilityEntry,
    file: string,
    template: string
): { problems: string[]; used: Set<string> } {
    const text = readFileSync(file, 'utf8');
    const declared = new Set((capability.variables ?? []).map((variable) => variable.name));
    const used = new Set([...text.matchAll(/\{\{([a-z][a-zA-Z0-9]*)\}\}/gu)].map((match) => match[1]));
    const problems: string[] = [];
    for (const name of used) {
        if (name !== 'appName' && !declared.has(name)) {
            problems.push(
                `capability "${capability.id}" template "${template}" uses undeclared variable "{{${name}}}"`
            );
        }
    }
    return { problems, used };
}
