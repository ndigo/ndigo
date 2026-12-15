/**
 * Shared discovery and validation for the vendored skill snapshot.
 *
 * The canonical skills live in the `ndigo-skills` repository. The monorepo
 * keeps a pinned copy under `skills/` so `ndigo ai init` works offline;
 * `sync-skills.mjs` refreshes that copy and records provenance in
 * `skills.lock.json`.
 *
 * The shape rules mirror the canonical validator,
 * `ndigo-skills/scripts/check.mjs`, which runs in that repository's CI. A
 * rule change must land in both: the lock pins content, not rules, so a
 * snapshot synced from a rule-breaking commit has to fail here too.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** Skills stay small so an agent can load one without spending its context. */
const MAX_SKILL_LINES = 120;

/** Skill ids are `ndigo-` prefixed directory names, mirrored from ndigo-skills. */
const skillIdPattern = /^ndigo-[a-z0-9-]+$/u;

/**
 * The optional `package` frontmatter field links a skill to the workspace
 * package that ships it; the monorepo build emits the packaged copy into that
 * package's `skills/` directory.
 */
const packageNamePattern = /^@ndigo\/[a-z0-9-]+$/u;

/**
 * The required `compatibility` frontmatter field: the compatible `@ndigo/*`
 * framework range in npm style over a concrete version.
 */
const compatibilityPattern =
    /^(?:[~^>=<]*\s*)?v?\d+\.\d+\.\d+(?:[-+][\w.]+)?(?:\s+(?:[~^>=<]*\s*)?v?\d+\.\d+\.\d+(?:[-+][\w.]+)?)?$/u;

/**
 * Reads and validates every `<id>/SKILL.md` directory under `root`.
 *
 * @param root - Directory containing the skill directories.
 * @returns Validated skills, sorted by id.
 */
export function readSkills(root) {
    if (!existsSync(root)) throw new Error(`skills directory not found: ${root}`);
    const ids = readdirSync(root)
        .filter((entry) => statSync(join(root, entry)).isDirectory() && existsSync(join(root, entry, 'SKILL.md')))
        .sort();
    if (ids.length === 0) throw new Error(`no skills found in ${root}`);
    return ids.map((id) => {
        const file = join(root, id, 'SKILL.md');
        const content = skillContent(root, id);
        const header = frontmatterHeader(content, file);
        return {
            id,
            content,
            package: skillPackage(header, file),
            compatibility: skillCompatibility(header, file),
        };
    });
}

/**
 * Reads and validates one skill file.
 *
 * @param root - Directory containing the skill directories.
 * @param id - Skill directory name.
 * @returns The skill file contents.
 */
export function skillContent(root, id) {
    const file = join(root, id, 'SKILL.md');
    const text = readFileSync(file, 'utf8');
    const header = frontmatterHeader(text, file);
    if (!skillIdPattern.test(id)) throw new Error(`${file}: skill id must match ${skillIdPattern.source}`);
    const name = /^name:\s*(.+)$/mu.exec(header)?.[1]?.trim();
    if (name !== id) throw new Error(`${file} declares name '${name}', expected '${id}'`);
    if (!/^description:\s*\S/mu.test(header)) throw new Error(`${file} is missing a description`);
    skillPackage(header, file); // validates the optional field when present
    const bodyLines = countLines(text);
    if (bodyLines > MAX_SKILL_LINES) {
        throw new Error(`${file} is ${bodyLines} lines; keep skills at or below ${MAX_SKILL_LINES}`);
    }
    return text;
}

function frontmatterHeader(text, file) {
    const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/u.exec(text);
    if (match === null) throw new Error(`${file} is missing its frontmatter block`);
    return match[1];
}

/**
 * Reads the optional `package` frontmatter field.
 *
 * @param header - The frontmatter block without its `---` fences.
 * @param file - The skill file, for error messages.
 * @returns The declared workspace package name, or undefined when absent.
 */
function skillPackage(header, file) {
    const raw = /^package:\s*(.+)$/mu.exec(header)?.[1]?.trim();
    if (raw === undefined) return undefined;
    const name = raw.replace(/^["']|["']$/gu, '');
    if (!packageNamePattern.test(name)) {
        throw new Error(`${file} declares package '${name}'; expected @ndigo/<lower-case-name>`);
    }
    return name;
}

/**
 * Reads and validates the required `compatibility` frontmatter field.
 *
 * @param header - The frontmatter block without its `---` fences.
 * @param file - The skill file, for error messages.
 * @returns The declared framework version range.
 */
function skillCompatibility(header, file) {
    const value = /^compatibility:\s*(.+)$/mu
        .exec(header)?.[1]
        ?.trim()
        .replace(/^["']|["']$/gu, '');
    if (value === undefined || value === '') {
        throw new Error(`${file} is missing its compatibility range; every canonical skill declares one`);
    }
    if (!compatibilityPattern.test(value)) {
        throw new Error(
            `${file} declares compatibility '${value}'; expected an npm-style range over a concrete version`
        );
    }
    return value;
}

/** Physical line count: a trailing newline does not start another line. */
function countLines(text) {
    const lines = text.split('\n');
    return text.endsWith('\n') ? lines.length - 1 : lines.length;
}
